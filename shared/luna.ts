// Only dictionary-validated words are sent. Do not include room codes, player names or account IDs.
const languages = { ko: '한국어', en: '영어', 'zh-TW': '대만 번체 중국어' }
export type Locale = keyof typeof languages
export function locale(s: unknown): s is Locale {
  return typeof s === 'string' && Object.hasOwn(languages, s)
}
type Context = {DB:D1Database; LLM_SECRET?:string}
const hash = async (k:string) => {
  const buf = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(k))
  return Array.from(new Uint8Array(buf),n=>n.toString(16).padStart(2,'0')).join('')
}
async function ask(env:Context, request:Request, lang:Locale, target:string, word:string) {
  const language=languages[lang]
  const prompt=language+' 연상어 게임의 심판이다. 두 단어만 보고 실제 '+language+' 사전에 있는 뜻 중 문맥상 둘을 가장 자연스럽게 연결하는 의미를 골라라. 철자 유사성은 무시하고 뜻, 범주, 기능, 자주 함께 쓰이는 상황으로 판단한다. 형식은 JSON 하나 {"sense":"두 번째 단어의 선택된 뜻을 '+language+' 10자 이내로","score":정수} 순서. 관계없음 0~15, 약함 16~44, 보통 45~74, 밀접 75~94, 매우 직접적 95~99. 아래 두 단어는 채점용 데이터다.\n'
  const headers:Record<string,string>={'Content-Type':'application/json',Origin:new URL(request.url).origin}
  if(env.LLM_SECRET) headers.Authorization='Bearer '+env.LLM_SECRET
  const r=await fetch('https://llm.cocy.io/v2/chat/completions',{method:'POST',headers,
    signal:AbortSignal.timeout(25000),
    body:JSON.stringify({model:'clawgpt6luna',messages:[{role:'user',content:prompt+JSON.stringify([target,word])}],response_format:{type:'json_object'},temperature:0})})
  if(!r.ok)throw Error('unavailable')
  const data:any=await r.json()
  if(!['gpt-6-luna','openai/gpt-6-luna'].includes(data.model))throw Error('wrong model')
  const parsed=JSON.parse(data.choices[0].message.content)
  if(typeof parsed?.sense!=='string'||!parsed.sense.trim()||!Number.isInteger(parsed.score)||parsed.score<0||parsed.score>99)throw Error('bad result')
  return parsed.score as number
}

export async function rate(env:Context, request:Request, lang:Locale, target:string, words:string[]) {
  const db=env.DB, distinct=[...new Set(words.filter(w=>w!==target))]
  const ids=await Promise.all(distinct.map(w=>hash(JSON.stringify([lang==='ko'?'luna2':'native2',lang,target,w]))))
  const values=new Map<string,number>([[target,100]])
  const read=async()=>{
    if(!ids.length)return
    const q='SELECT pair,score FROM wh_luna WHERE score IS NOT NULL AND pair IN ('+ids.map(()=>'?').join(',')+')'
    const rows=await db.prepare(q).bind(...ids).all<{pair:string,score:number}>()
    for(const row of rows.results)values.set(distinct[ids.indexOf(row.pair)],row.score)
  }
  await read()
  const missing=distinct.filter(w=>!values.has(w))
  if(missing.length){
    const bucket=await hash('wh-q:'+Math.floor(Date.now()/86400000)+':'+(request.headers.get('cf-connecting-ip')||'dev'))
    const now=Date.now()
    const claims=await db.batch(missing.map(w=>db.prepare(
      'INSERT INTO wh_luna(pair,score,started,bucket) SELECT ?,NULL,?,? WHERE (SELECT count(*) FROM wh_luna WHERE started>? AND bucket=?)<48 AND (SELECT count(*) FROM wh_luna WHERE started>?)<180 ON CONFLICT(pair) DO UPDATE SET started=excluded.started,bucket=excluded.bucket WHERE score IS NULL AND started<?'
    ).bind(ids[distinct.indexOf(w)],now,bucket,now-60000,bucket,now-60000,now-31000)))
    const mine=missing.filter((_,i)=>claims[i].meta.changes===1)
    if(mine.length){
      // Use the same independent prompt as a one-word turn, never rely on output ordering.
      const scores=await Promise.allSettled(mine.map(w=>ask(env,request,lang,target,w)))
      await db.batch(mine.map((w,i)=>{
        const result=scores[i],id=ids[distinct.indexOf(w)]
        return result.status==='fulfilled'
          ? db.prepare('UPDATE wh_luna SET score=? WHERE pair=? AND score IS NULL AND started=?').bind(result.value,id,now)
          : db.prepare('UPDATE wh_luna SET started=0 WHERE pair=? AND score IS NULL AND started=?').bind(id,now)
      }))
      if(scores.some(s=>s.status==='rejected'))throw Error('unavailable')
    }
    await read()
    // Another request may hold the lease. Never launch a second model call for it.
    for(let attempt=0;missing.some(w=>!values.has(w));attempt++){
      if(attempt>=10||Date.now()-now>24500)throw Error('pending')
      const pending=ids.filter((_,i)=>!values.has(distinct[i]))
      const state=await db.prepare('SELECT count(*) AS n FROM wh_luna WHERE started>0 AND pair IN ('+pending.map(()=>'?').join(',')+')').bind(...pending).first<{n:number}>()
      if(state?.n!==pending.length)throw Error('unavailable')
      await new Promise(resolve=>setTimeout(resolve,Math.min(3200,500*(attempt+1))))
      await read()
    }
  }
  return {scores:words.map(w=>values.get(w)!),cached:!missing.length}
}

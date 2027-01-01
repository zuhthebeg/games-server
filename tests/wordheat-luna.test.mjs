// Local only. Requires 007_wordheat_luna and Luna binding or seeded test pairs.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
const token=()=>randomBytes(16).toString('hex'), owner=token(), player=token()
const post=async(data,key=owner,status=200)=>{
 const r=await fetch('http://127.0.0.1:8973/api/wordheat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key,version:3,...data})})
 const o=await r.json()
 assert.equal(r.status,status,JSON.stringify(o))
 assert(!('answer' in o)&&!('sense' in o))
 return o
}
const answer='독수리'
const hint=(hints,status)=>post({action:'hint',answer,hints},owner,status)
assert.equal((await hint(['독수리'],400)).error,'reveal')
assert.equal((await hint(['쀏쀏쀏'],400)).error,'word')
const hints=[]
for(const w of ['수리','매','조류','세탁기','날개']){
 hints.push(w)
 const result=await hint(hints)
 assert.deepEqual(result,await hint(hints))
 if(result.done)break
}
const p=await post({action:'create',answer,hints,listed:false})
assert.equal(p.listed,false)
const get=await post({action:'get',id:p.id},player)
assert.deepEqual(get.hints,p.hints)
const guess=guess=>post({action:'guess',id:p.id,guess},player)
for (const h of p.hints) assert.equal((await guess(h.w)).heat,h.s)
assert.equal((await guess(answer)).heat,100)
await post({action:'close',id:p.id})
console.log('PASS Luna hint + create + private get + score reuse + solve + close')

import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{WatchSession} from './index.mjs';
import {valid} from './schema.mjs';
const url='https://mahjong-test.invalid/v1/mahjong-tv', origin=new URL(url).origin, w='b'.repeat(64), r='a'.repeat(32);
const full={dealer:0,wind:0,honba:0,handNo:1,remain:80,lang:'ko',turn:0,result:null,
  seats:[0,1,2,3].map(wind=>({wind,score:500000,discards:[],flowers:[],melds:[]}))};
const payload=JSON.stringify(full);
const win=bet=>({...full,turn:null,result:{kind:'tsumo',winner:2,from:null,tai:3,bet,
  delta:[-bet,-bet,3*bet,-bet],yaku:[['멘젠츠모',3]]}});
for(const bet of [100,1000,10000,100000]){
  test(`relay schema accepts a ${bet}G winning settlement`,()=>assert.equal(valid(win(bet)),true));
}
test('relay schema rejects unsupported stakes and private settlement fields',()=>{
  for(const bet of [0,99,101,500,100001,'100'])assert.equal(valid(win(bet)),false);
  const frame=win(1000);frame.result.winningHand=['m1'];assert.equal(valid(frame),false);
});
function internal(method,authority='',path='/'){
  return new Request('https://internal.invalid'+path,{method,headers:{'X-Watch-Publisher':authority,...method==='GET'&&{Upgrade:'websocket'}}});
}
const native=globalThis.Response;
class LocalSocket extends EventTarget {
  history=[];
  accept(){}
  send(data){this.history.push(data);}
  close(code){if(this.history.some(x=>Array.isArray(x)))return;this.history.push([code]);this.dispatchEvent(new Event('close'));}
  receive(data){this.dispatchEvent(new MessageEvent('message',{data}));}
}
test('relay enforces origin, protocol, rate limiter and separate publisher credentials',async()=>{
  const env={CREATE_LIMIT:{limit:async()=>({success:false})},TRAFFIC_LIMIT:{limit:async()=>({success:false})}};
  assert.equal((await worker.fetch(new Request(url,{method:'POST'}),env)).status,403);
  assert.equal((await worker.fetch(new Request(url+'?key='+r),env)).status,404);
  assert.equal((await worker.fetch(new Request(url,{method:'POST',headers:{Origin:origin}}),env)).status,429);
  assert.equal((await worker.fetch(new Request(url,{method:'DELETE',headers:{Origin:origin,'X-Watch-Key':r}}),env)).status,403);
  assert.equal((await worker.fetch(new Request(url+'/socket',{headers:{Origin:origin,Upgrade:'websocket','Sec-WebSocket-Protocol':'mahjong-tv-v1,'+r+',bad'}}),env)).status,403);
});
test('bounded admission: 12 per UTC day, only one persisted counter',async()=>{
  let row;
  const s=new WatchSession({storage:{transaction:async fn=>fn({get:async()=>row,put:async(k,x)=>{assert.equal(k,'count');row=x;}})}});
  for(let i=0;i<12;i++)assert.equal((await s.fetch(internal('POST',w,'/admit'))).status,204);
  assert.equal((await s.fetch(internal('POST',w,'/admit'))).status,429);
  assert.deepEqual(Object.keys(row).sort(),['count','day']);
});
test('read-only viewers, bounded connections, fresh baseline on reconnect, idle and hard expiry',async()=>{
  const old=globalThis.WebSocketPair;
  globalThis.WebSocketPair=class{constructor(){this[0]=this[1]=new LocalSocket();}};
  globalThis.Response=class extends native{constructor(body,init){if(init.status===101)return {status:101,client:init.webSocket};super(body,init);}};
  const s=new WatchSession({});
  const init=()=>s.fetch(internal('POST',w));
  const socket=async(key='')=>(await s.fetch(internal('GET',key))).client;
  try{
    assert.equal((await init()).status,204);
    assert.equal((await s.fetch(internal('GET','c'.repeat(64)))).status,403);
    assert.equal((await s.fetch(internal('DELETE'))).status,403);
    const p=await socket(w), v=await socket();assert.equal(p.history.at(-1),'n0');
    p.receive(payload);assert.equal(v.history.at(-1),'s'+payload);assert.equal(p.history.at(-1),'n1');
    const late=await socket();assert.equal(late.history.at(-1),'s'+payload);
    v.receive('h');assert.deepEqual(v.history.at(-1),[1008]);assert.equal(p.history.at(-1),'n1');
    const replaced=await socket(w);assert.deepEqual(p.history.at(-1),[4001]);assert.equal(late.history.at(-1),'w');
    replaced.receive(payload);assert.equal(late.history.at(-1),'s'+payload);
    const grow=JSON.stringify({...full,remain:79});s.session.lastFrame-=100;replaced.receive(grow);
    assert.equal(late.history.at(-1),'u'+grow);
    for(let i=0;i<3;i++)await socket();assert.equal((await s.fetch(internal('GET'))).status,429);
    assert.equal((await s.fetch(internal('DELETE',w))).status,204);
    assert.deepEqual(late.history.at(-1),[4000]);assert.equal((await s.fetch(internal('GET'))).status,410);
    await init();const malformed=await socket(w);malformed.receive(JSON.stringify({...full,wall:['m1']}));assert.deepEqual(malformed.history.at(-1),[1008]);
    s.session.updated-=22001;assert.equal((await s.fetch(internal('GET'))).status,410);
    await init();s.session.expires=Date.now()-1;assert.equal((await s.fetch(internal('GET'))).status,410);
  } finally {s.end();globalThis.Response=native;globalThis.WebSocketPair=old;}
});

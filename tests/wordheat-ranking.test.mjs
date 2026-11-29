import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { buildSync } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';
const out = path.join(os.tmpdir(), 'wordheat-rank-' + process.pid + '.mjs');
buildSync({ entryPoints:[new URL('../functions/api/rankings/wordheat.ts', import.meta.url).pathname], bundle:true, format:'esm', platform:'node', outfile:out });
const mod = await import(out); process.on('exit', () => { try { fs.unlinkSync(out); } catch {} });
function d1(){
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE users (id TEXT PRIMARY KEY, nickname TEXT, email TEXT, is_anonymous INTEGER DEFAULT 1); CREATE TABLE rankings (user_id TEXT PRIMARY KEY, match3_best_score INTEGER DEFAULT 0, match3_updated_at TEXT);");
  return { raw:db, prepare(q){ let v = []; const st = () => db.prepare(q); return { bind(...a){ v = a; return this; }, async run(){ const r = st().run(...v); return { meta:{ changes:Number(r.changes) } }; }, async all(){ return { results:st().all(...v) }; }, async first(){ return st().get(...v) ?? null; } }; } };
}
const post = (DB, body) => mod.onRequestPost({ request:new Request('https://relay.cocy.io/api/rankings/wordheat', { method:'POST', headers:{ 'Content-Type':'application/json' }, body:typeof body === 'string' ? body : JSON.stringify(body) }), env:{ DB } });
const get = (DB, q = '') => mod.onRequestGet({ request:new Request('https://relay.cocy.io/api/rankings/wordheat' + q), env:{ DB } });
test('rejects malformed or out-of-range submissions', async () => {
  const DB = d1();
  for (const b of ['nope', {}, { userId:'u1', score:10, players:2 }, { userId:'u1', score:37, players:2, win:true }, { userId:'u1', score:109, players:4, win:true },
    { userId:'u1', score:-1, players:2, win:false }, { userId:'u1', score:1.5, players:2, win:false }, { userId:'u1', score:5, players:5, win:false }, { userId:'u1', score:5, players:1, win:false },
    { userId:'x'.repeat(65), score:5, players:2, win:false }, { userId:'u1', score:'5', players:2, win:false }]) {
    const r = await post(DB, b); assert.equal(r.status, 400, JSON.stringify(b));
  }
  assert.equal((await (await get(DB)).json()).rankings.length, 0);
});
test('accumulates per finished game, one game per 60 s, leaves other games alone', async () => {
  const DB = d1();
  DB.raw.exec("INSERT INTO users (id, nickname) VALUES ('m3', 'other'); INSERT INTO rankings (user_id, match3_best_score) VALUES ('m3', 900);");
  let r = await post(DB, { userId:'u1', nickname:'수진', score:36, players:2, win:true });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { success:true, total:36, games:1, wins:1 });
  r = await post(DB, { userId:'u1', nickname:'수진', score:10, players:2, win:false });
  assert.equal(r.status, 429); assert.equal(r.headers.get('Retry-After'), '60');
  DB.raw.exec("UPDATE rankings SET wordheat_updated_at = datetime('now', '-61 seconds') WHERE user_id = 'u1'");
  r = await post(DB, { userId:'u1', nickname:'수진', score:108 - 72, players:4, win:false });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { success:true, total:72, games:2, wins:1 });
  r = await post(DB, { userId:'u2', nickname:'민호', score:108, players:4, win:true });
  assert.equal(r.status, 200);
  const g = await (await get(DB, '?limit=5')).json();
  assert.equal(g.success, true);
  assert.deepEqual(g.rankings.map(x => [x.nickname, x.best_score, x.games, x.wins]), [['민호', 108, 1, 1], ['수진', 72, 2, 1]]);
  assert.equal(DB.raw.prepare("SELECT match3_best_score FROM rankings WHERE user_id = 'm3'").get().match3_best_score, 900);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) c FROM rankings").get().c, 3);
});
test('options and limit clamp', async () => {
  const DB = d1();
  const o = await mod.onRequestOptions({ request:new Request('https://relay.cocy.io/api/rankings/wordheat', { method:'OPTIONS' }) });
  assert.equal(o.status, 204);
  assert.equal((await get(DB, '?limit=99999')).status, 200);
  assert.equal((await get(DB, '?limit=abc')).status, 200);
});

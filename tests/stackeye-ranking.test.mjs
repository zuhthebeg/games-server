import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { buildSync } from 'esbuild';
import { DatabaseSync } from 'node:sqlite';
const out = path.join(os.tmpdir(), 'stackeye-rank-' + process.pid + '.mjs');
buildSync({ entryPoints:[new URL('../functions/api/rankings/stackeye.ts', import.meta.url).pathname], bundle:true, format:'esm', platform:'node', outfile:out });
const mod = await import(out); process.on('exit', () => { try { fs.unlinkSync(out); } catch {} });
function d1(){
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE users (id TEXT PRIMARY KEY, nickname TEXT, email TEXT, is_anonymous INTEGER DEFAULT 1); CREATE TABLE rankings (user_id TEXT PRIMARY KEY, match3_best_score INTEGER DEFAULT 0, match3_updated_at TEXT);");
  db.exec(migration); db.exec(migration);
  return { raw:db, async batch(stmts){ return Promise.all(stmts.map(s => s.execute())); }, prepare(q){ let v = []; const st = () => db.prepare(q); return { bind(...a){ v = a; return this; }, async run(){ const r = st().run(...v); return { meta:{ changes:Number(r.changes) } }; }, async execute(){ if (/^\s*SELECT/i.test(q)) return { results:st().all(...v) }; return this.run(); }, async all(){ return { results:st().all(...v) }; }, async first(){ return st().get(...v) ?? null; } }; } };
}
const URLB = 'http://127.0.0.1/api/rankings/stackeye';
const A = '1'.repeat(64), B = '2'.repeat(64), C = '3'.repeat(64), D = '4'.repeat(64);
const migration = fs.readFileSync(new URL('../migrations/005_stackeye_rankings.sql', import.meta.url), 'utf8');
const headers = (key) => key ? { Authorization: 'Bearer ' + key } : {};
const post = (DB, body, key = A, extra = {}) => mod.onRequestPost({ request:new Request(URLB, { method:'POST', duplex:'half', headers:{ 'Content-Type':'application/json', ...headers(key), ...extra }, body:typeof body === 'string' || body instanceof ReadableStream ? body : JSON.stringify(body) }), env:{ DB } });
const get = (DB, q = '', key) => mod.onRequestGet({ request:new Request(URLB + q, { headers:headers(key) }), env:{ DB } });
// 시작 블록 {x:60,w:180}. x=60이면 퍼펙트(폭 유지), x=-130은 완전히 빗나감.
const perfect = (n) => Array.from({ length:n }, () => [60, 2000]);
const MISS = [-130, 5000];
const game = (n, extra = {}) => ({ v:1, floors:n, drops:[...perfect(n), MISS], ...extra });

test('replay recomputes floors, perfect rate and average error from the tap log', () => {
  let r = mod.replayStackeye([...perfect(3), MISS]);
  assert.deepEqual([r.ok, r.floors, r.perfectRate, r.avgMs], [true, 3, 100, 0]);
  // 10단위 오른쪽으로 벗어나 잘림(속도 150 → 67ms), 이어서 잘린 블록 위에 퍼펙트
  r = mod.replayStackeye([[70, 2000], [70, 2000], [-110, 5000]]);
  assert.equal(r.ok, true); assert.equal(r.floors, 2); assert.equal(r.perfectRate, 50); assert.equal(r.avgMs, Math.round((10 / 150 * 1000 + 0) / 2));
  // 클라이언트(games/stackeye/game.js)에서 실제로 기록한 판과 같은 결과를 내야 한다
  r = mod.replayStackeye(FIXTURE.drops);
  assert.deepEqual({ floors:r.floors, perfectRate:r.perfectRate, avgMs:r.avgMs }, FIXTURE.expect);
});

test('rejects malformed, impossible or inconsistent records', async () => {
  const DB = d1();
  const bad = [
    'nope', {}, game(3, { userId:'account' }), game(3, { nickname:'private' }), game(3, { country:'KR' }), game(3, { v:2 }), game(3, { v:undefined }),
    game(3, { floors:4 }), game(3, { floors:0, drops:[MISS] }), game(3, { floors:'3' }),
    game(3, { drops:perfect(4) }),                       // 마지막이 실패가 아님(끝나지 않은 판)
    game(3, { drops:[...perfect(2), MISS, [60, 2000]] }), // 실패 뒤 탭
    game(1, { drops:[[400, 9000], MISS] }),              // 이동 범위 밖
    game(1, { drops:[[60, 10], MISS] }),                 // 10ms에 204단위 이동 불가
    game(1, { drops:[[60.123, 2000], MISS] }),           // 소수 셋째 자리
    game(1, { drops:[[60, 2000.5], MISS] }), game(1, { drops:[[60, -1], MISS] }), game(1, { drops:[[60, 600001], MISS] }),
    game(1, { drops:[[60], MISS] }), game(1, { drops:[['60', 2000], MISS] }), game(1, { drops:[[NaN, 2000], MISS] }),
    game(999, { drops:[...perfect(1000), MISS] }),
  ];
  for (const b of bad) { const r = await post(DB, b); assert.equal(r.status, 400, JSON.stringify(b).slice(0, 120)); }
  const big = await post(DB, JSON.stringify(game(1)) + ' '.repeat(70000));
  assert.equal(big.status, 413);
  assert.equal((await (await get(DB)).json()).rankings.length, 0);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) c FROM users').get().c, 0);
});

test('streams a byte-bounded body, including understated length and split UTF-8', async () => {
  const DB = d1(), N = mod.STACKEYE_MAX_BODY, encode = s => new TextEncoder().encode(s);
  const input = JSON.stringify(game(1));
  const stream = (chunks, closed = true) => new ReadableStream({ start(c) { chunks.forEach(b => c.enqueue(b)); if (closed) c.close(); } });
  let cancelled = false;
  const over = new ReadableStream({ start(c) { c.enqueue(encode(input)); c.enqueue(encode(' '.repeat(N))); }, cancel() { cancelled = true; } });
  assert.equal((await post(DB, over, A, { 'Content-Length':'42' })).status, 413);
  assert.equal(cancelled, true);
  assert.equal((await post(DB, input, A, { 'Content-Length': String(N + 1) })).status, 413);
  const unicode = input.replace('"v"', '"한"') + ' '.repeat(N - input.length - 1);
  assert.ok(unicode.length < N && encode(unicode).length > N);
  assert.equal((await post(DB, stream([encode(unicode)]))).status, 413);
  const cut = encode(input.replace('"v"', '"한"'));
  assert.equal((await post(DB, stream([cut.slice(0, 3), cut.slice(3)]))).status, 400);
  assert.equal((await post(DB, input + ' '.repeat(N - input.length))).status, 200);
});

test('private-device ownership and cooldown do not touch profiles or other ranks', async () => {
  const DB = d1();
  DB.raw.exec("INSERT INTO users (id, nickname, email) VALUES ('existing', 'original', 'private@example.invalid'); INSERT INTO rankings (user_id, match3_best_score) VALUES ('existing', 900);");
  const readShared = () => JSON.stringify(['users','rankings'].map(t => DB.raw.prepare(`SELECT * FROM ${t}`).all()));
  const shared = readShared();
  assert.equal((await post(DB, game(5), null)).status, 401);
  assert.equal((await post(DB, game(5), 'mock.jwt.auth')).status, 401);
  assert.equal((await post(DB, game(5, { userId:'existing', nickname:'changed' }))).status, 400);
  const concurrent = await Promise.all([post(DB, game(5)), post(DB, game(5))]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 429]);
  const before429 = DB.raw.prepare('SELECT * FROM stackeye_devices').get();
  const denied = await post(DB, game(8));
  assert.equal(denied.status, 429); assert.equal(denied.headers.get('Retry-After'), '10');
  assert.deepEqual(DB.raw.prepare('SELECT * FROM stackeye_devices').get(), before429);
  const age = () => DB.raw.exec('UPDATE stackeye_devices SET last_post_at = unixepoch() - 11');
  age();
  assert.equal((await (await post(DB, game(3))).json()).me.floors, 5);
  age();
  assert.equal((await (await post(DB, game(8))).json()).me.floors, 8);
  assert.equal((await (await get(DB, '?userId=existing', B)).json()).me, null);
  assert.equal((await (await post(DB, game(2), B)).json()).me.floors, 2);
  assert.equal((await (await get(DB, '', A)).json()).me.floors, 8);
  assert.equal(readShared(), shared);
});

test('competition rank is consistent across list, limit boundaries and private rank', async () => {
  const DB = d1();
  await post(DB, game(4), A);
  await post(DB, game(4), B);
  await post(DB, { v:1, floors:4, drops:[[70, 2000], [70, 2000], [70, 2000], [70, 2000], [-120, 5000]] }, C);
  await post(DB, game(2), D);
  DB.raw.exec('UPDATE stackeye_devices SET updated_at = updated_at + 100 WHERE alias = (SELECT max(alias) FROM stackeye_devices WHERE perfect_rate = 100 AND floors = 4)');
  const g = await (await get(DB, '?limit=10', C)).json();
  assert.deepEqual(g.rankings.map(x => [x.rank, x.floors, x.is_me]), [[1,4,0],[1,4,0],[3,4,1],[4,2,0]]);
  assert.deepEqual([g.me.rank, g.me.floors, g.me.perfect_rate], [3, 4, 75]);
  assert.equal(g.total, 4);
  for (const key of [A, B]) {
    const r = await (await get(DB, '?limit=1', key)).json();
    assert.equal(r.me.rank, 1); assert.equal(r.rankings.length, 1);
  }
  const publicResponse = await get(DB, '?userId=' + A + '&limit=-5');
  assert.equal(publicResponse.headers.get('Cache-Control'), 'private, no-store');
  const pub = await publicResponse.json();
  assert.equal(pub.me, null);
  assert.ok(pub.rankings.every(r => !r.is_me && /^[a-f0-9]{16}$/.test(r.alias)));
  assert.deepEqual(Object.keys(pub.rankings[0]).sort(), ['alias','floors','is_me','perfect_rate','rank']);
  for (const row of DB.raw.prepare('SELECT * FROM stackeye_devices').all()) {
    assert.ok(![A,B,C,D].includes(row.owner_hash));
    assert.ok(!row.owner_hash.includes(row.alias));
    assert.ok(!JSON.stringify(pub).includes(row.owner_hash));
  }
  const o = await mod.onRequestOptions({ request:new Request(URLB, { method:'OPTIONS' }) });
  assert.equal(o.status, 204); assert.match(o.headers.get('Access-Control-Allow-Headers'), /Authorization/);
});

// tmp parity 스크립트가 games/stackeye/game.js 규칙으로 만든 판(3000판 비교 불일치 0)
const FIXTURE = {"drops":[[59.13,3066],[56.97,3232],[63.72,3452],[53.79,3598],[65.35,3010],[60.42,3707],[64.89,1903],[61.42,2779],[62.69,3604],[54.09,1555],[55.58,1028],[61.52,1367],[59.24,968],[66.21,3221],[-109.41,2762]],"expect":{"floors":14,"perfectRate":71,"avgMs":18}};

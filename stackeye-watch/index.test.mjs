import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { WatchSession, validate } from './index.mjs';
const origin = 'https://stackeye-watch.test', url = origin + '/v1/stackeye';
const sample = { floor: 1, blocks: [[60, 180], [61, 178]], state: 'play', moving: [-33, 178, -1], perfect: true };
const ready = { floor: 0, blocks: [[60, 180]], state: 'ready', moving: null, perfect: false };

function harness(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const objects = new Map(), limiter = { limit: async () => ({ success: true }) }, data = new Map();
  let serial = Promise.resolve();
  const ctx = { storage: { transaction(fn) {
    const result = serial.then(() => fn({ get: k => data.get(k), put: (k, v) => data.set(k, v) }));
    serial = result.catch(() => {}); return result;
  } } };
  class Socket {
    sent = []; closed = []; events = {};
    accept() {}
    addEventListener(name, fn) { this.events[name] = fn; }
    send(data) { this.sent.push(data); }
    message(data) { this.events.message({ data }); }
    close(code) { this.closed.push(code); this.events.close?.(); }
  }
  const response = globalThis.Response;
  t.mock.method(globalThis, 'Response', function (...args) {
    const { status, webSocket, headers } = args[1] || {};
    if (status === 101) return { status, webSocket, headers: new Headers(headers) };
    return new response(...args);
  });
  globalThis.Response.json = response.json;
  globalThis.WebSocketPair = class { constructor() { this[0] = new Socket(); this[1] = this[0]; } };
  t.after(() => { delete globalThis.WebSocketPair; });
  const env = { CREATE_LIMIT: limiter, TRAFFIC_LIMIT: limiter, SESSIONS: {
    idFromName: k => k, get(k) {
      if (!objects.has(k)) objects.set(k, new WatchSession(ctx));
      return { fetch: (target, init) => objects.get(k).fetch(new Request(target, init)) };
    }
  } };
  const call = (method, headers = {}, target = url) => worker.fetch(new Request(target, { method, headers: { Origin: origin, ...headers } }), env);
  const create = async () => { const r = await call('POST'); assert.equal(r.status, 201); return r.json(); };
  const connect = (read, write) => call('GET', { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': ['stackeye-v2', read, ...(write ? [write] : [])].join(', ') }, url + '/socket');
  const revoke = (read, write) => call('DELETE', { 'X-Watch-Key': read, 'X-Watch-Publisher': write });
  return { env, call, create, connect, revoke, data };
}

test('schema rejects extra/identity/replay fields and out-of-range shape or motion', () => {
  assert.deepEqual(validate(sample), sample);
  for (const bad of [null, { ...sample, identity: 'player' }, { ...sample, log: [[2, 5]] }, { ...sample, floor: 2 },
    { ...sample, blocks: Array(21).fill([60, 180]) }, { ...sample, moving: [Infinity, 42, -1] }, { ...sample, moving: [0, 175, 1] },
    { ...sample, moving: [0, 178, 3] }, { ...sample, perfect: 2 }, { ...sample, state: 'over' }]) assert.equal(validate(bad), null);
});

test('scope, strict same origin, independent keys, read-only socket, revoke', async t => {
  const { call, create, connect, revoke, data } = harness(t);
  const a = await create(), b = await create();
  assert.match(a.read, /^[a-f0-9]{32}$/); assert.match(a.write, /^[a-f0-9]{64}$/);
  assert.notEqual(a.read, b.read); assert.notEqual(a.write, b.write);
  assert.equal((await call('POST', { Origin: 'https://other.example' })).status, 403);
  assert.equal((await call('POST', {}, url + '?token=***')).status, 404);
  assert.equal((await call('POST', {}, origin + '/api/rankings/stackeye')).status, 404);
  assert.equal((await call('OPTIONS')).status, 405);
  assert.equal((await call('PUT')).status, 405);
  assert.equal((await connect(a.read, b.write)).status, 403);
  assert.equal((await revoke(a.read, b.write)).status, 403);
  assert.equal((await revoke(a.read, a.read)).status, 403);
  const publisher = await connect(a.read, a.write);
  assert.equal(publisher.status, 101);
  assert.equal(publisher.headers.get('Sec-WebSocket-Protocol'), 'stackeye-v2');
  assert.equal(publisher.headers.get('Cache-Control'), 'no-store');
  let viewer = (await connect(a.read)).webSocket;
  publisher.webSocket.message(JSON.stringify(sample));
  assert.equal(publisher.webSocket.sent.at(-1), 'a');
  assert.deepEqual(JSON.parse(viewer.sent.at(-1)), sample);
  viewer.message(JSON.stringify({...sample, floor: 999}));
  assert.deepEqual(viewer.closed, [1008]);
  viewer = (await connect(a.read)).webSocket;
  assert.deepEqual(JSON.parse(viewer.sent.at(-1)), sample);
  assert.equal((await revoke(a.read, a.write)).status, 204);
  assert.deepEqual(viewer.closed, [4000]);
  assert.equal((await connect(a.read)).status, 410);
  assert.equal((await connect(b.read)).status, 101);
  assert.deepEqual([...data.values()], [{ day: 0, count: 2 }]);
});

test('cadence, socket and attach budgets, oversized frames, and edge rate-limits', async t => {
  const { env, create, connect, call } = harness(t);
  const a = await create();
  const p = (await connect(a.read, a.write)).webSocket;
  p.message(JSON.stringify(ready)); p.message(JSON.stringify(ready));
  assert.deepEqual(p.closed, [1008]);
  const oversized = (await connect(a.read, a.write)).webSocket;
  oversized.message(' '.repeat(1025)); assert.deepEqual(oversized.closed, [1008]);
  const viewers = [];
  for (let i = 0; i < 4; i++) viewers.push((await connect(a.read)).webSocket);
  assert.equal((await connect(a.read)).status, 429);
  for (const v of viewers) v.close(1000);
  for (let i = 6; i < 32; i++) (await connect(a.read)).webSocket.close(1000);
  assert.equal((await connect(a.read)).status, 429);
  env.TRAFFIC_LIMIT = env.CREATE_LIMIT = { limit: async () => ({ success: false }) };
  assert.equal((await connect(a.read)).status, 429);
  assert.equal((await call('POST')).status, 429);
});

test('idle cut-off pushes terminal close; valid heartbeats cannot exceed absolute deadline', async t => {
  const { create, connect } = harness(t);
  const idle = await create(), full = await create();
  const i = (await connect(idle.read)).webSocket, v = (await connect(full.read)).webSocket, p = (await connect(full.read, full.write)).webSocket;
  p.message(JSON.stringify(ready));
  t.mock.timers.tick(19_999); p.message('h');
  assert.deepEqual(i.closed, []); assert.equal(v.sent.at(-1), 'h');
  t.mock.timers.tick(1);
  assert.deepEqual(i.closed, [4000]); assert.equal((await connect(idle.read)).status, 410);
  for (let n = 0; n < 177; n++) { t.mock.timers.tick(10_000); p.message('h'); }
  t.mock.timers.tick(9999); p.message("h");
  assert.deepEqual(p.closed, []);
  t.mock.timers.tick(1);
  assert.deepEqual(v.closed, [4000]); assert.deepEqual(p.closed, [4000]);
  assert.equal((await connect(full.read, full.write)).status, 410);
});

test('global durable 16/day admission budget holds under concurrent starts and resets next UTC day', async t => {
  const { call, data } = harness(t);
  const r = await Promise.all(Array.from({length: 24}, () => call('POST')));
  assert.equal(r.filter(x => x.status === 201).length, 16);
  assert.equal(r.filter(x => x.status === 429).length, 8);
  assert.deepEqual([...data.values()], [{ day: 0, count: 16 }]);
  t.mock.timers.tick(86_400_000);
  assert.equal((await call('POST')).status, 201);
  assert.deepEqual([...data.values()], [{ day: 1, count: 1 }]);
});

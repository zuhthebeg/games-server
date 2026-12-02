import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { WatchSession, validate } from './index.mjs';
const origin = 'https://game.cocy.io', url = 'https://stackeye-watch.cocy.io/v1/stackeye';
const sample = { floor: 1, blocks: [[60, 180], [61, 178]], state: 'play', moving: [-33, 178], perfect: true };
function harness() {
  const objects = new Map(), limiter = { limit: async () => ({ success: true }) };
  const env = { GAME_ORIGIN: origin, CREATE_LIMIT: limiter, TRAFFIC_LIMIT: limiter, SESSIONS: {
    idFromName: key => key, get(key) {
      if (!objects.has(key)) objects.set(key, new WatchSession());
      return { fetch: (target, init) => objects.get(key).fetch(new Request(target, init)) };
    }
  } };
  const call = (method, { read, write, body, headers = {}, target = url } = {}) => worker.fetch(new Request(target, {
    method, headers: { Origin: origin, ...(read && { 'X-Watch-Key': read }), ...(write && { 'X-Watch-Publisher': write }),
      ...(body && { 'Content-Type': 'application/json' }), ...headers }, body, ...(body instanceof ReadableStream && { duplex: 'half' })
  }), env);
  const create = async () => {
    const r = await call('POST'); assert.equal(r.status, 201); return r.json();
  };
  return { call, create, env };
}

test('validated public schema rejects identities, traces, malformed and unbounded geometry', () => {
  assert.deepEqual(validate(sample), sample);
  for (const bad of [null, { ...sample, identity: 'player' }, { ...sample, log: [[2, 5]] }, { ...sample, floor: 2 },
    { ...sample, blocks: Array(21).fill([60, 180]) }, { ...sample, moving: [Infinity, 42] }, { ...sample, moving: [0, -2] },
    { ...sample, perfect: 2 }, { ...sample, state: 'over' }]) assert.equal(validate(bad), null);
});

test('scope, CORS, random read capability, independent publisher authority and revocation', async () => {
  const { call, create } = harness();
  const a = await create(), b = await create(), body = JSON.stringify(sample);
  assert.match(a.read, /^[a-f0-9]{32}$/); assert.match(a.write, /^[a-f0-9]{64}$/);
  assert.notEqual(a.read, b.read); assert.notEqual(a.write, b.write);
  assert.equal((await call('POST', { headers: { Origin: 'https://other.example' } })).status, 403);
  assert.equal((await call('POST', { target: url + '?token=test' })).status, 404);
  assert.equal((await call('POST', { target: 'https://stackeye-watch.cocy.io/api/rankings/stackeye' })).status, 404);
  assert.equal((await call('OPTIONS')).headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal((await call('GET', { read: a.read })).status, 204);
  assert.equal((await call('PUT', { read: a.read, body })).status, 403);
  assert.equal((await call('PUT', { read: a.read, write: b.write, body })).status, 403);
  assert.equal((await call('DELETE', { read: a.read, write: b.write })).status, 403);
  assert.equal((await call('PUT', { ...a, body })).status, 204);
  const r = await call('GET', { read: a.read });
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await r.json(), sample);
  assert.equal((await call('DELETE', a)).status, 204);
  assert.equal((await call('GET', { read: a.read })).status, 410);
  assert.equal((await call('PUT', { ...a, body })).status, 410);
  assert.equal((await call('GET', { read: b.read })).status, 204);
});

test('declared and streamed oversized bodies, invalid fields, rate-limit, publisher cadence', async t => {
  t.mock.method(Date, 'now', () => 200);
  const { call, create, env } = harness();
  const session = await create();
  assert.equal((await call('PUT', { ...session, body: ' '.repeat(1025), headers: { 'Content-Length': '1025' } })).status, 400);
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(500)); c.enqueue(new Uint8Array(525)); c.close(); } });
  assert.equal((await call('PUT', { ...session, body: stream })).status, 400);
  assert.equal((await call('PUT', { ...session, body: JSON.stringify({ ...sample, trace: [] }) })).status, 400);
  assert.equal((await call('PUT', { ...session, body: JSON.stringify(sample) })).status, 204);
  assert.equal((await call('PUT', { ...session, body: JSON.stringify(sample) })).status, 429);
  env.TRAFFIC_LIMIT = { limit: async () => ({ success: false }) };
  assert.equal((await call('GET', session)).status, 429);
  env.CREATE_LIMIT = env.TRAFFIC_LIMIT;
  assert.equal((await call('POST')).status, 429);
});

test('idle expiry cannot be extended by viewers; hard expiry cannot be extended by writes', async t => {
  let now = 123;
  t.mock.method(Date, 'now', () => now);
  const { call, create } = harness(), idle = await create(), fresh = await create(), opened = now;
  now += 19_999;
  assert.equal((await call('GET', idle)).status, 204);
  assert.equal((await call('PUT', { ...fresh, body: JSON.stringify(sample) })).status, 204);
  now++;
  assert.equal((await call('GET', idle)).status, 410);
  while (now + 19_000 < opened + 30 * 60_000) {
    now += 19_000;
    assert.equal((await call('PUT', { ...fresh, body: JSON.stringify(sample) })).status, 204);
  }
  now = opened + 30 * 60_000;
  assert.equal((await call('GET', fresh)).status, 410);
});

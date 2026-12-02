// Real Workerd idle expiry after publisher transport dies without DELETE. Loopback only.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
const origin = 'http://127.0.0.1:19349', api = origin + '/v1/stackeye';
const created = await fetch(api, { method: 'POST', headers: { Origin: origin } });
assert.equal(created.status, 201);
const {read, write} = await created.json();
function open(protocols) { return new WebSocket(api.replace('http:', 'ws:') + '/socket', ['stackeye-v2', ...protocols], { origin }); }
const publisher = open([read, write]), viewer = open([read]);
const cleanup = setTimeout(() => { publisher.terminate(); viewer.terminate(); }, 24_000);
try {
  await Promise.all([once(publisher, 'open'), once(viewer, 'open')]);
  const closed = once(viewer, 'close');
  const frame = new Promise(resolve => viewer.on('message', data => { if (data[0] === 123) resolve(JSON.parse(data)); }));
  publisher.send(JSON.stringify({ floor: 0, blocks: [[60, 180]], state: 'ready', moving: null, perfect: false }));
  assert.equal((await frame).state, 'ready');
  const before = performance.now();
  publisher.terminate();
  const [code] = await closed;
  assert.equal(code, 4000);
  assert.ok(performance.now() - before >= 19_000, 'must not expire early');
  const rejected = open([read]);
  rejected.on('error', () => {});
  const [err] = await once(rejected, 'error');
  assert.match(err.message, /410/);
  console.log('PASS real Workerd: disconnected publisher (no DELETE), viewer 4000 at 20s, later join 410');
} finally { clearTimeout(cleanup); publisher.terminate(); viewer.terminate(); }

// Dedicated, ephemeral StackEye transport. No game-room, account, ranking, or storage bindings.
const PATH = '/v1/stackeye';
const READ = /^[a-f0-9]{32}$/;
const WRITE = /^[a-f0-9]{64}$/;
const HARD_MS = 30 * 60_000, IDLE_MS = 20_000, MIN_WRITE_MS = 100, MAX_BYTES = 1024;
const base = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const reply = (status, value = null, headers = {}) => value === null
  ? new Response(null, { status, headers: { ...base, ...headers } })
  : Response.json(value, { status, headers: { ...base, ...headers } });
const random = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), v => v.toString(16).padStart(2, '0')).join('');
const inRange = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const pair = (b, moving) => Array.isArray(b) && b.length === 2 && inRange(b[0], moving ? -205 : 0, moving ? 365 : 300)
  && inRange(b[1], 0.01, 180) && (moving || b[0] + b[1] <= 301);

export function validate(s) {
  if (!s || typeof s !== 'object' || Object.keys(s).sort().join(',') !== 'blocks,floor,moving,perfect,state') return null;
  const { floor, state, blocks, moving, perfect } = s;
  if (!Number.isInteger(floor) || !inRange(floor, 0, 1_000_000) || !['ready', 'play', 'over'].includes(state)
    || !Array.isArray(blocks) || blocks.length !== Math.min(floor + 1, 20) || !blocks.every(b => pair(b, false))
    || (state === 'play' ? !pair(moving, true) : moving !== null)
    || typeof perfect !== 'boolean' || (perfect && (state !== 'play' || floor === 0)) || (state === 'ready' && floor !== 0)) return null;
  return { floor, state, blocks, moving, perfect };
}

async function bounded(request) {
  if (request.headers.get('Content-Type') !== 'application/json' || !request.body) return null;
  if (Number(request.headers.get('Content-Length')) > MAX_BYTES) return null;
  const r = request.body.getReader(), bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  try {
    while (true) {
      const { value, done } = await r.read();
      if (done) break;
      if (size + value.length > MAX_BYTES) { void r.cancel().catch(() => {}); return null; }
      bytes.set(value, size); size += value.length;
    }
    return validate(JSON.parse(new TextDecoder().decode(bytes.subarray(0, size))));
  } catch (_) { return null; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), method = request.method;
    if (url.pathname !== PATH || url.search) return reply(404);
    if (!env.GAME_ORIGIN || request.headers.get('Origin') !== env.GAME_ORIGIN) return reply(403);
    const cors = { 'Access-Control-Allow-Origin': env.GAME_ORIGIN, Vary: 'Origin' };
    if (method === 'OPTIONS') return reply(204, null, { ...cors,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE', 'Access-Control-Allow-Headers': 'Content-Type, X-Watch-Key, X-Watch-Publisher',
      'Access-Control-Max-Age': '600' });
    if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) return reply(405, null, cors);
    const key = request.headers.get('X-Watch-Key') || '', authority = request.headers.get('X-Watch-Publisher') || '';
    if (method !== 'POST' && !READ.test(key)) return reply(404, null, cors);
    if ((method === 'PUT' || method === 'DELETE') && !WRITE.test(authority)) return reply(403, null, cors);
    // Provider-supplied IP used only as an ephemeral rate-limit key; never stored, forwarded, or logged by this app.
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limiter = method === 'POST' ? env.CREATE_LIMIT : env.TRAFFIC_LIMIT;
    if (!(await limiter.limit({ key: method + ':' + ip })).success) return reply(429, null, { ...cors, 'Retry-After': '1' });
    const relay = (read, write, body) => env.SESSIONS.get(env.SESSIONS.idFromName(read)).fetch('https://session.internal/', {
      method, headers: { 'X-Watch-Publisher': write }, body
    });
    if (method === 'POST') {
      if (Number(request.headers.get('Content-Length')) > 0) return reply(400, null, cors);
      const read = random(16), write = random(32);
      const res = await relay(read, write);
      return res.ok ? reply(201, { read, write }, cors) : reply(503, null, cors);
    }
    let payload;
    if (method === 'PUT') {
      payload = await bounded(request);
      if (!payload) return reply(400, null, cors);
    }
    const res = await relay(key, method === 'GET' ? '' : authority, payload && JSON.stringify(payload));
    return new Response(res.body, { status: res.status, headers: { ...base, ...cors,
      ...(res.headers.has('Content-Type') ? { 'Content-Type': res.headers.get('Content-Type') } : {}) } });
  }
};

export class WatchSession {
  constructor() { this.session = null; }
  async fetch(request) {
    const authority = request.headers.get('X-Watch-Publisher'), method = request.method;
    if (method === 'POST') {
      if (this.session) return reply(409);
      const now = Date.now();
      this.session = { authority, expires: now + HARD_MS, updated: now, snapshot: null };
      return reply(204);
    }
    // Await body before taking a reference or checking existence so stop wins over in-flight writes.
    const snapshot = method === 'PUT' ? await request.json() : null;
    const s = this.session, now = Date.now();
    if (!s || now >= s.expires || now - s.updated >= IDLE_MS) { this.session = null; return reply(410); }
    if (method === 'GET') return s.snapshot ? reply(200, s.snapshot) : reply(204);
    if (authority !== s.authority) return reply(403);
    if (method === 'DELETE') { this.session = null; return reply(204); }
    if (method !== 'PUT') return reply(405);
    if (s.snapshot && now - s.updated < MIN_WRITE_MS) return reply(429);
    s.snapshot = snapshot; s.updated = now;
    return reply(204);
  }
}

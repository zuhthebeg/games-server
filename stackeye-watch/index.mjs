// Standalone relay. Capabilities stay out of paths, queries, persistence and app logs.
const HARD_MS = 30 * 60_000, IDLE_MS = 20_000, DAILY_MAX = 16;
const MIN_FRAME_MS = 250, MAX_VIEWERS = 4, MAX_ATTACH = 32;
const ROOT = '/v1/stackeye', PROTOCOL = 'stackeye-v2';
const READ = /^[a-f0-9]{32}$/, WRITE = /^[a-f0-9]{64}$/;
const base = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const reply = (status, value = null) => value === null ? new Response(null, { status, headers: base }) : Response.json(value, { status, headers: base });
const random = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), v => v.toString(16).padStart(2, '0')).join('');
const inRange = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const block = b => Array.isArray(b) && b.length === 2 && inRange(b[0], 0, 300) && inRange(b[1], .01, 180) && b[0] + b[1] <= 301;
const motion = m => Array.isArray(m) && m.length === 3 && inRange(m[0], -205, 365) && inRange(m[1], .01, 180) && (m[2] === 1 || m[2] === -1);
export function validate(s) {
  if (!s || typeof s !== 'object' || Object.keys(s).sort().join(',') !== 'blocks,floor,moving,perfect,state') return null;
  const { floor, state, blocks, moving, perfect } = s;
  if (!Number.isInteger(floor) || !inRange(floor, 0, 1_000_000) || !['ready', 'play', 'over'].includes(state)
    || !Array.isArray(blocks) || blocks.length !== Math.min(floor + 1, 20) || !blocks.every(block)
    || (state === 'play' ? !motion(moving) || moving[1] !== blocks.at(-1)[1] : moving !== null)
    || typeof perfect !== 'boolean' || (perfect && (state !== 'play' || floor === 0)) || (state === 'ready' && floor !== 0)) return null;
  return { floor, state, blocks, moving, perfect };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), { method } = request;
    if (url.search || ![ROOT, ROOT + '/socket'].includes(url.pathname)) return reply(404);
    if (request.headers.get('Origin') !== url.origin) return reply(403);
    const socket = url.pathname.endsWith('/socket');
    if (socket ? method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' : !['POST', 'DELETE'].includes(method)) return reply(405);
    let read, write = '';
    if (socket) {
      const [p, r, w, ...extra] = (request.headers.get('Sec-WebSocket-Protocol') || '').split(/,\s*/);
      if (p !== PROTOCOL || !READ.test(r || '') || (w !== undefined && !WRITE.test(w)) || extra.length) return reply(403);
      read = r; write = w || '';
    } else if (method === 'DELETE') {
      read = request.headers.get('X-Watch-Key'); write = request.headers.get('X-Watch-Publisher');
      if (!READ.test(read || '') || !WRITE.test(write || '')) return reply(403);
    } else if (Number(request.headers.get('Content-Length')) > 0 || request.headers.has('Transfer-Encoding')) return reply(400);
    // The edge limiter is per-source and best-effort, not an account request quota.
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const limiter = method === 'POST' ? env.CREATE_LIMIT : env.TRAFFIC_LIMIT;
    if (!(await limiter.limit({ key: ip })).success) return reply(429);
    const object = name => env.SESSIONS.get(env.SESSIONS.idFromName(name));
    if (method === 'POST') {
      if (!(await object('daily-admissions').fetch('https://session.internal/admit', { method })).ok) return reply(429);
      read = random(16); write = random(32);
    }
    const headers = { 'X-Watch-Publisher': write, ...(socket && { Upgrade: 'websocket' }) };
    const res = await object(read).fetch('https://session.internal/', { method, headers });
    if (method === 'POST') return res.ok ? reply(201, { read, write }) : reply(503);
    return res; // Preserve the platform's WebSocket upgrade object.
  }
};

export class WatchSession {
  constructor(ctx) { this.ctx = ctx; this.session = null; this.timer = 0; }
  active() {
    const s = this.session;
    if (s && Date.now() >= Math.min(s.expires, s.updated + IDLE_MS)) this.end();
    return this.session;
  }
  schedule(s) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (this.active() === s) this.schedule(s); }, Math.max(1, Math.min(s.expires, s.updated + IDLE_MS) - Date.now()));
  }
  end() {
    const s = this.session;
    if (!s) return;
    this.session = null;
    clearTimeout(this.timer);
    if (s.publisher) this.close(s.publisher, 4000);
    for (const ws of s.viewers) this.close(ws, 4000);
  }
  close(ws, code) { try { ws.close(code); } catch (_) {} }
  send(ws, data) { try { ws.send(data); } catch (_) { this.close(ws, 1011); } }
  async admit() {
    // Only this reserved object uses disk, for one counter row; no capabilities or frames.
    const day = Math.floor(Date.now() / 86_400_000);
    const admitted = await this.ctx.storage.transaction(async tx => {
      const old = await tx.get('count');
      if (old && old.day > day) return false;
      const count = old?.day === day ? old.count : 0;
      if (count >= DAILY_MAX) return false;
      await tx.put('count', { day, count: count + 1 });
      return true;
    });
    return reply(admitted ? 204 : 429);
  }
  async fetch(request) {
    const authority = request.headers.get('X-Watch-Publisher'), { method } = request;
    if (method === 'POST') {
      if (new URL(request.url).pathname === '/admit') return this.admit();
      if (this.active()) return reply(409);
      const now = Date.now();
      this.session = { authority, expires: now + HARD_MS, updated: now, lastFrame: -Infinity, snapshot: null,
        attached: 0, publisher: null, viewers: new Set() };
      this.schedule(this.session);
      return reply(204);
    }
    const s = this.active();
    if (!s) return reply(410);
    if (authority && authority !== s.authority) return reply(403);
    if (method === 'DELETE') {
      if (!authority) return reply(403);
      this.end(); return reply(204);
    }
    if (method !== 'GET' || request.headers.get('Upgrade') !== 'websocket') return reply(405);
    if (s.attached >= MAX_ATTACH || (!authority && s.viewers.size >= MAX_VIEWERS)) return reply(429);
    s.attached++;
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    if (authority) {
      if (s.publisher) this.close(s.publisher, 4001);
      s.publisher = ws;
    } else s.viewers.add(ws);
    const remove = () => { if (s.publisher === ws) s.publisher = null; s.viewers.delete(ws); };
    ws.addEventListener('close', remove);
    ws.addEventListener('error', remove);
    ws.addEventListener('message', ({ data }) => {
      if (this.active() !== s) return;
      if (s.publisher !== ws) { this.close(ws, 1008); return; }
      const now = Date.now();
      if (typeof data !== 'string' || data.length > 1024 || new TextEncoder().encode(data).length > 1024 || now - s.lastFrame < MIN_FRAME_MS) { this.close(ws, 1008); return; }
      let snapshot;
      try { if (data !== 'h') snapshot = validate(JSON.parse(data)); } catch (_) {}
      if (!snapshot && (data !== 'h' || !s.snapshot || s.snapshot.state === 'play')) { this.close(ws, 1008); return; }
      s.updated = s.lastFrame = now;
      if (snapshot) s.snapshot = snapshot;
      this.schedule(s);
      this.send(ws, 'a');
      const message = snapshot ? JSON.stringify(snapshot) : 'h';
      for (const viewer of s.viewers) this.send(viewer, message);
    });
    this.send(ws, `t${s.expires - Date.now()}`);
    if (!authority && s.snapshot) this.send(ws, JSON.stringify(s.snapshot));
    return new Response(null, { status: 101, webSocket: client, headers: { ...base, 'Sec-WebSocket-Protocol': PROTOCOL } });
  }
}

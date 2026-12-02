// GET/POST /api/rankings/stackeye — 탑쌓기(Stack Eye) 최고 층수 랭킹
// 점수는 플레이어 기기에서 나온다. 서버는 탭 기록(블록을 멈춘 위치·경과 시간)을 게임 규칙대로 다시 쌓아
// 층수·퍼펙트 비율·평균 오차를 직접 계산하고, 규칙상 불가능한 기록만 거른다.
// 한계: 정상 규칙을 지키는 위조 기록(봇이 정확한 위치를 계산해 보낸 기록)은 구별할 수 없다.
import type { D1Database } from '@cloudflare/workers-types';

interface Env { DB: D1Database; }

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Cache-Control': 'private, no-store',
    'Vary': 'Authorization',
    'Content-Type': 'application/json',
};

// ---- 게임 규칙: games 저장소 stackeye/game.js 와 같아야 한다 ----
const FIELD = 300, BASE_W = 180, PERFECT_TOL = 5, REGROW = 6;
const START_SPEED = 150, SPEED_STEP = 8, MAX_SPEED = 430, TRAVEL_PAD = 40;
export const STACKEYE_RULES_VERSION = 1;
export const STACKEYE_MAX_DROPS = 1000;          // 최대 999층 + 마지막 실패
export const STACKEYE_MAX_DROP_MS = 600000;      // 한 블록에 10분 이상 걸린 기록은 받지 않는다
export const STACKEYE_MIN_INTERVAL_SEC = 10;     // 기기 credential당 10초에 1회
export const STACKEYE_MAX_BODY = 64 * 1024;

type Block = { x: number; w: number };
function speedFor(floor: number) { return Math.min(MAX_SPEED, START_SPEED + SPEED_STEP * floor); }
function travelBounds(top: Block) {
    const w = top.w;
    return { lo: Math.min(-TRAVEL_PAD, top.x - w - 24), hi: Math.max(FIELD + TRAVEL_PAD - w, top.x + w + 24) };
}
function resolveDrop(prev: Block, cur: Block, combo: number) {
    const off = cur.x - prev.x;
    const err = Math.abs(off);
    if (err <= PERFECT_TOL) {
        const c = combo + 1;
        let w = prev.w, x = prev.x;
        if (c >= 3 && w < BASE_W) {
            const nw = Math.min(BASE_W, w + REGROW);
            x = x - (nw - w) / 2;
            w = nw;
        }
        return { kind: 'perfect', x, w, err, combo: c };
    }
    const overlap = prev.w - err;
    if (overlap <= 0) return { kind: 'miss', x: cur.x, w: 0, err, combo: 0 };
    if (off > 0) return { kind: 'cut', x: cur.x, w: overlap, err, combo: 0 };
    return { kind: 'cut', x: prev.x, w: overlap, err, combo: 0 };
}

export type Replay = { ok: true; floors: number; perfectRate: number; avgMs: number | null; durationMs: number } | { ok: false; error: string };

// drops: [[x, t], ...] — x는 멈춘 블록 왼쪽 끝(소수 둘째 자리까지), t는 그 블록이 나온 뒤 탭까지 ms(정수)
export function replayStackeye(drops: unknown): Replay {
    if (!Array.isArray(drops) || drops.length < 1 || drops.length > STACKEYE_MAX_DROPS) return { ok: false, error: 'drops length' };
    const stack: Block[] = [{ x: (FIELD - BASE_W) / 2, w: BASE_W }];
    let combo = 0, perfects = 0, landed = 0, sumMs = 0, durationMs = 0;
    for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        if (!Array.isArray(d) || d.length !== 2) return { ok: false, error: 'drop shape' };
        const x = d[0], t = d[1];
        if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x * 100 - Math.round(x * 100)) > 1e-6) return { ok: false, error: 'drop x' };
        if (!Number.isInteger(t) || t < 0 || t > STACKEYE_MAX_DROP_MS) return { ok: false, error: 'drop t' };
        const top = stack[stack.length - 1];
        const n = stack.length;
        const b = travelBounds(top);
        const v = speedFor(n - 1);
        const start = n % 2 === 1 ? b.lo : b.hi;
        if (x < b.lo - 0.01 || x > b.hi + 0.01) return { ok: false, error: 'drop out of range' };
        // 블록은 시작점에서 초속 v로만 움직인다(프레임 한 칸 여유). 그보다 멀리 간 기록은 불가능.
        if (Math.abs(x - start) > v * (t / 1000 + 0.05) + 1) return { ok: false, error: 'drop too fast' };
        durationMs += t;
        const r = resolveDrop(top, { x, w: top.w }, combo);
        if (r.kind === 'miss') {
            if (i !== drops.length - 1) return { ok: false, error: 'drop after miss' };
            break;
        }
        if (i === drops.length - 1) return { ok: false, error: 'game not over' };
        landed++;
        if (r.kind === 'perfect') perfects++;
        sumMs += (r.err / v) * 1000;
        combo = r.combo;
        stack.push({ x: r.x, w: r.w });
    }
    return {
        ok: true,
        floors: stack.length - 1,
        perfectRate: landed ? Math.round((perfects / landed) * 100) : 0,
        avgMs: landed ? Math.round(sumMs / landed) : null,
        durationMs,
    };
}

export function validateStackeye(body: any): Replay {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'invalid body' };
    if (Object.keys(body).some(key => key !== 'v' && key !== 'floors' && key !== 'drops')) return { ok: false, error: 'unexpected field' };
    if (body.v !== STACKEYE_RULES_VERSION) return { ok: false, error: 'unsupported version' };
    if (!Number.isInteger(body.floors) || body.floors < 1 || body.floors >= STACKEYE_MAX_DROPS) return { ok: false, error: 'floors out of range' };
    const r = replayStackeye(body.drops);
    if (!r.ok) return r;
    if (r.floors !== body.floors) return { ok: false, error: 'inconsistent record' };
    return r;
}

class BodyTooLarge extends Error {}
async function readBody(request: Request): Promise<unknown> {
    const length = request.headers.get('Content-Length');
    if (length !== null && Number(length) > STACKEYE_MAX_BODY) {
        void request.body?.cancel().catch(() => {});
        throw new BodyTooLarge();
    }
    if (!request.body) throw new Error('missing body');
    const reader = request.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0, text = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > STACKEYE_MAX_BODY) throw new BodyTooLarge();
            text += decoder.decode(value, { stream: true });
        }
        return JSON.parse(text + decoder.decode());
    } finally {
        // Do not wait for upstream cancellation (e.g. a tee or stalled producer).
        void reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

function json(data: unknown, status = 200, extra = {}) {
    return Response.json(data, { status, headers: { ...CORS, ...extra } });
}
function credential(request: Request) {
    return /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('Authorization') || '')?.[1] || null;
}
async function ownerHash(secret: string) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret.toLowerCase()));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

type Rank = { rank: number; floors: number; perfect_rate: number; avg_ms: number };
// Competition ranking: equal floors and perfect rate share rank (1, 1, 3).
// Time and alias only stabilize row ordering; they never affect rank.
const RANK = `(SELECT COUNT(*) + 1 FROM stackeye_devices ahead
               WHERE (ahead.floors, ahead.perfect_rate) > (r.floors, r.perfect_rate))`;
const mine = (DB: D1Database, owner: string) => DB.prepare(`
    SELECT ${RANK} AS rank, r.floors, r.perfect_rate, r.avg_ms
    FROM stackeye_devices r WHERE r.owner_hash = ?`).bind(owner);

export const onRequestOptions: PagesFunction = async () =>
    new Response(null, { status: 204, headers: CORS });

export const onRequestGet: PagesFunction<Env> = async ({ request, env: { DB } }) => {
    const url = new URL(request.url);
    const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') || '10', 10) || 10, 50));
    const secret = credential(request);
    if (request.headers.has('Authorization') && !secret) return json({ success: false, error: 'invalid credential' }, 401);
    try {
        const owner = secret ? await ownerHash(secret) : '';
        // Read the list and private rank from the same D1 snapshot.
        const [top, tally, own] = await DB.batch<{ alias: string; floors: number; perfect_rate: number; is_me: number; total?: number }>([
            DB.prepare(`SELECT r.alias, r.floors, r.perfect_rate,
                CASE WHEN r.owner_hash = ? THEN 1 ELSE 0 END AS is_me
                FROM stackeye_devices r
                ORDER BY r.floors DESC, r.perfect_rate DESC, r.updated_at, r.alias LIMIT ?`).bind(owner, limit),
            DB.prepare('SELECT COUNT(*) AS total FROM stackeye_devices'),
            mine(DB, owner),
        ]);
        let rank = 0;
        const rankings = top.results.map((row, i, rows) => {
            if (i === 0 || row.floors !== rows[i - 1].floors || row.perfect_rate !== rows[i - 1].perfect_rate) rank = i + 1;
            return { ...row, rank };
        });
        return json({ success: true, rankings, total: tally.results[0].total, me: own.results[0] || null });
    } catch {
        return json({ success: false, error: 'ranking unavailable' }, 500);
    }
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env: { DB } }) => {
    const secret = credential(request);
    if (!secret) return json({ success: false, error: 'invalid credential' }, 401);
    let body: unknown;
    try {
        body = await readBody(request);
    } catch (error) {
        return error instanceof BodyTooLarge
            ? json({ success: false, error: 'too large' }, 413)
            : json({ success: false, error: 'invalid body' }, 400);
    }
    const v = validateStackeye(body);
    if (!v.ok) return json({ success: false, error: v.error }, 400);
    try {
        const owner = await ownerHash(secret);
        const better = '(excluded.floors, excluded.perfect_rate) > (stackeye_devices.floors, stackeye_devices.perfect_rate)';
        // Gate and score update are one statement, so a rejected request changes nothing.
        const [write, own] = await DB.batch<Rank>([
            DB.prepare(`INSERT INTO stackeye_devices (owner_hash, floors, perfect_rate, avg_ms, updated_at, last_post_at)
                VALUES (?, ?, ?, ?, unixepoch(), unixepoch())
                ON CONFLICT(owner_hash) DO UPDATE SET
                    floors = CASE WHEN ${better} THEN excluded.floors ELSE stackeye_devices.floors END,
                    perfect_rate = CASE WHEN ${better} THEN excluded.perfect_rate ELSE stackeye_devices.perfect_rate END,
                    avg_ms = CASE WHEN ${better} THEN excluded.avg_ms ELSE stackeye_devices.avg_ms END,
                    updated_at = CASE WHEN ${better} THEN excluded.updated_at ELSE stackeye_devices.updated_at END,
                    last_post_at = excluded.last_post_at
                WHERE stackeye_devices.last_post_at <= excluded.last_post_at - ?`)
                .bind(owner, v.floors, v.perfectRate, v.avgMs, STACKEYE_MIN_INTERVAL_SEC),
            mine(DB, owner),
        ]);
        if (!write.meta.changes) return json({ success: false, error: 'too_soon' }, 429, { 'Retry-After': String(STACKEYE_MIN_INTERVAL_SEC) });
        return json({ success: true, floors: v.floors, perfect_rate: v.perfectRate, avg_ms: v.avgMs, me: own.results[0] });
    } catch {
        return json({ success: false, error: 'ranking unavailable' }, 500);
    }
};

// GET/POST /api/rankings/wordheat — 단어 온도 누적 점수 랭킹
// 점수는 클라이언트(각자 기기)에서 채점되므로 서버는 결과의 진위를 알 수 없다.
// 서버 측 최소 검증: 인원(2~4)·점수 범위(0~36×(인원-1)) 정수 검사, 사용자당 60초에 1판만 반영.
import type { D1Database } from '@cloudflare/workers-types';
import { ensureCountryColumn, extractCountry, updateUserCountry } from './_rank_utils';

interface Env { DB: D1Database; }

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json',
};

export const WORDHEAT_MIN_INTERVAL_SEC = 60;
export const WORDHEAT_MAX_PER_OPPONENT = 36; // 2라운드 공격 18 + 수비 18

export function validateWordheat(body: any): { ok: true; userId: string; nickname: string | null; score: number; players: number; win: boolean } | { ok: false; error: string } {
    if (!body || typeof body !== 'object') return { ok: false, error: 'invalid body' };
    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    if (!userId || userId.length > 64) return { ok: false, error: 'userId required' };
    const players = body.players;
    if (!Number.isInteger(players) || players < 2 || players > 4) return { ok: false, error: 'players must be 2-4' };
    const score = body.score;
    if (!Number.isInteger(score) || score < 0 || score > WORDHEAT_MAX_PER_OPPONENT * (players - 1)) return { ok: false, error: 'score out of range' };
    if (typeof body.win !== 'boolean') return { ok: false, error: 'win must be boolean' };
    const nickname = typeof body.nickname === 'string' && body.nickname.trim() ? body.nickname.trim().slice(0, 24) : null;
    return { ok: true, userId, nickname, score, players, win: body.win };
}

async function ensureColumns(DB: D1Database) {
    const cols = ['wordheat_total INTEGER DEFAULT 0', 'wordheat_games INTEGER DEFAULT 0', 'wordheat_wins INTEGER DEFAULT 0', 'wordheat_updated_at TEXT'];
    for (const col of cols) {
        try { await DB.prepare(`ALTER TABLE rankings ADD COLUMN ${col}`).run(); } catch { }
    }
    await ensureCountryColumn(DB);
}

async function ensureUser(DB: D1Database, userId: string, nickname: string | null, country: string | null) {
    await DB.prepare('INSERT OR IGNORE INTO users (id, nickname, is_anonymous) VALUES (?, ?, 1)')
        .bind(userId, nickname || null).run();
    if (nickname) {
        await DB.prepare('UPDATE users SET nickname = ? WHERE id = ? AND (nickname IS NULL OR nickname != ?)')
            .bind(nickname, userId, nickname).run();
    }
    await updateUserCountry(DB, userId, country);
}

export const onRequestOptions: PagesFunction = async () =>
    new Response(null, { status: 204, headers: CORS });

// GET — 누적 점수 순위
export const onRequestGet: PagesFunction<Env> = async (context) => {
    const { DB } = context.env;
    const url = new URL(context.request.url);
    const limit = Math.max(1, Math.min(parseInt(url.searchParams.get('limit') || '30') || 30, 100));
    try {
        await ensureColumns(DB);
        const result = await DB.prepare(`
            SELECT
                r.user_id,
                u.country AS country,
                COALESCE(u.nickname, '익명#' || substr(r.user_id, 1, 6)) AS nickname,
                COALESCE(r.wordheat_total, 0) AS best_score,
                COALESCE(r.wordheat_games, 0) AS games,
                COALESCE(r.wordheat_wins, 0) AS wins,
                r.wordheat_updated_at AS updated_at
            FROM rankings r
            LEFT JOIN users u ON r.user_id = u.id
            WHERE COALESCE(r.wordheat_games, 0) > 0
            ORDER BY r.wordheat_total DESC, r.wordheat_wins DESC, r.wordheat_updated_at ASC
            LIMIT ?
        `).bind(limit).all();
        return Response.json({ success: true, rankings: result.results || [] }, { headers: CORS });
    } catch (error) {
        return Response.json({ success: false, error: String(error) }, { status: 500, headers: CORS });
    }
};

// POST — 끝난 한 판의 점수를 누적
export const onRequestPost: PagesFunction<Env> = async (context) => {
    const { DB } = context.env;
    let body: any = null;
    try { body = await context.request.json(); } catch { }
    const v = validateWordheat(body);
    if (!v.ok) return Response.json({ success: false, error: v.error }, { status: 400, headers: CORS });
    try {
        await ensureColumns(DB);
        await ensureUser(DB, v.userId, v.nickname, extractCountry(context.request));
        await DB.prepare('INSERT OR IGNORE INTO rankings (user_id) VALUES (?)').bind(v.userId).run();
        const updated = await DB.prepare(`
            UPDATE rankings
            SET wordheat_total = COALESCE(wordheat_total, 0) + ?,
                wordheat_games = COALESCE(wordheat_games, 0) + 1,
                wordheat_wins = COALESCE(wordheat_wins, 0) + ?,
                wordheat_updated_at = datetime('now')
            WHERE user_id = ?
              AND (wordheat_updated_at IS NULL OR wordheat_updated_at <= datetime('now', ?))
        `).bind(v.score, v.win ? 1 : 0, v.userId, `-${WORDHEAT_MIN_INTERVAL_SEC} seconds`).run();
        if (!((updated.meta?.changes || 0) > 0)) {
            return Response.json({ success: false, error: 'too_soon' }, { status: 429, headers: { ...CORS, 'Retry-After': String(WORDHEAT_MIN_INTERVAL_SEC) } });
        }
        const row = await DB.prepare('SELECT wordheat_total, wordheat_games, wordheat_wins FROM rankings WHERE user_id = ?')
            .bind(v.userId).first<{ wordheat_total: number; wordheat_games: number; wordheat_wins: number }>();
        return Response.json({ success: true, total: row?.wordheat_total || 0, games: row?.wordheat_games || 0, wins: row?.wordheat_wins || 0 }, { headers: CORS });
    } catch (error) {
        return Response.json({ success: false, error: String(error) }, { status: 500, headers: CORS });
    }
};

// Public asynchronous WordHeat. Never send a row, answer, identity or vector to a player.
type Bindings = { DB: D1Database; ASSETS: Fetcher }
type Entry = [string, string]
type Puzzle = {
  seq: number
  id: string
  hint: string
  heat: number
  answer: string
  maker: string
  solves: number
  listed: number
}
const reply = (data: object, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
const fail = (error: string, status = 400) => reply({ error }, status)
const hex = (bytes: Uint8Array) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('')
const digest = async (s: string) =>
  hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))))
const token = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s)
const word = (s: unknown): s is string => typeof s === 'string' && /^[가-힣]{1,20}$/.test(s)
// Earlier puzzles store a single Korean word. New ones carry ordered, server-scored hints.
const clues = (p: Puzzle): Hint[] => (p.hint.startsWith('[') ? JSON.parse(p.hint) : [{ w: p.hint, s: p.heat }])
const visible = (p: Puzzle, me: string) => ({
  id: p.id,
  seq: p.seq,
  hint: clues(p)[0].w,
  hints: clues(p),
  heat: p.heat,
  solves: p.solves,
  own: p.maker === me,
  listed: !!p.listed,
})
const cache = new Map<number, Record<string, Entry>>()
function shard(w: string) {
  let h = 0
  for (const c of w) h = Math.imul(h, 31) + c.charCodeAt(0)
  return h & 127
}
async function lookup(env: Bindings, url: string, w: string) {
  const key = shard(w)
  let rows = cache.get(key)
  if (!rows) {
    const r = await env.ASSETS.fetch(new URL('/wh-v1/' + key + '.json', url).href)
    if (!r.ok) throw Error('dictionary')
    rows = await r.json<Record<string, Entry>>()
    if (cache.size >= 8) cache.delete(cache.keys().next().value!)
    cache.set(key, rows)
  }
  return rows[w]
}
// Same quantized cosine and category bonus as wordheat/space.mjs. Only exact hits reach 100.
function score(a: Entry, b: Entry, x = atob(a[0]), liveScore = false) {
  const y = atob(b[0])
  let xx = 0,
    yy = 0,
    xy = 0
  for (let i = 0; i < 80; i++) {
    for (let shift = 0; shift <= 4; shift += 4) {
      const u = ((x.charCodeAt(i) >> shift) & 15) - 8,
        v = ((y.charCodeAt(i) >> shift) & 15) - 8
      xx += u * u
      yy += v * v
      xy += u * v
    }
  }
  const length = (n: number) => (liveScore ? Math.fround(Math.sqrt(n)) : Math.sqrt(n))
  const sim = xy / (length(xx) * length(yy) || 1)
  const n = Math.round(8 + 91 * (1 - Math.exp(-3.9 * Math.max(0, sim))))
  return Math.min(99, a[1] && a[1] === b[1] ? Math.max(52, n + 8) : n)
}
type Hint = { w: string; s: number; a?: 1 }
type Rules = { secrets: string[]; hot: Record<string, Hint>; targets: Record<string, Entry> }
let live: Rules | undefined
const nearest = new Map<string, string[]>()
async function asset<T>(env: Bindings, url: string, file: string) {
  const r = await env.ASSETS.fetch(new URL('/wh-v1/rules/' + file + '.json', url).href)
  if (!r.ok) throw Error('rules')
  return r.json<T>()
}
const tableCache = new Map<number, Record<string, string>>()
async function table(env: Bindings, url: string, w: string) {
  const k = shard(w)
  let rows = tableCache.get(k)
  if (!rows) {
    rows = await asset<Record<string, string>>(env, url, String(k))
    if (tableCache.size >= 12) tableCache.delete(tableCache.keys().next().value!)
    tableCache.set(k, rows)
  }
  return rows[w]
}
// loadRow + pct from the standalone duel. Extend the same rule to custom answers.
async function judge(env: Bindings, url: string, answer: string) {
  const a = await lookup(env, url, answer)
  if (!a) return null
  const rules = (live ??= await asset<Rules>(env, url, 'live'))
  const index = rules.secrets.indexOf(answer)
  if (index >= 0)
    return {
      auto: rules.hot[answer],
      heat: async (w: string) => {
        const b = await table(env, url, w)
        return b ? atob(b).charCodeAt(index) : null
      },
    }
  let rank = nearest.get(answer)
  if (!rank) {
    const raw = atob(a[0])
    rank = Object.entries(rules.targets)
      .filter(([w]) => !w.includes(answer) && !answer.includes(w))
      .map(([w, b]) => ({ w, s: score(a, b, raw, true) }))
      .sort((x, y) => y.s - x.s)
      .slice(0, 6)
      .map((x) => x.w)
    if (nearest.size >= 128) nearest.delete(nearest.keys().next().value!)
    nearest.set(answer, rank)
  }
  const top = rank
  return {
    auto: { w: top[0], s: 99 },
    heat: async (w: string) => {
      const j = top.indexOf(w)
      if (j >= 0) return Math.min(99, 95 + Math.round(((9 - j) * 4) / 9))
      const b = await lookup(env, url, w)
      if (!b) return null
      const n = Math.min(83, Math.round(score(a, b, atob(a[0]), true) * 0.88))
      return Math.round((n * 94) / 83)
    },
  }
}
export const onRequestPost: PagesFunction<Bindings> = async ({ env, request }) => {
  if (
    !request.headers.get('content-type')?.startsWith('application/json') ||
    Number(request.headers.get('content-length')) > 1024
  )
    return fail('request')
  const data = await request.json<Record<string, unknown>>().catch(() => null)
  if (!data || !token(data.key)) return fail('request')
  const { key, action, id, guess, answer } = data
  const db = env.DB,
    me = await digest('maker:' + key)
  try {
    if (action === 'list') {
      const before = Number(data.before) || Number.MAX_SAFE_INTEGER
      if (!Number.isSafeInteger(before) || before <= 0) return fail('request')
      const own = data.mine === true
      const rows = await db
        .prepare(
          'SELECT seq,id,maker,hint,heat,solves,listed FROM wh_puzzles WHERE closed=0 AND ' +
            (own ? 'maker=?' : 'listed=?') +
            ' AND seq<? ORDER BY seq DESC LIMIT 21',
        )
        .bind(own ? me : 1, before)
        .all<Puzzle>()
      return reply({
        items: rows.results.slice(0, 20).map((p) => visible(p, me)),
        more: rows.results.length > 20,
      })
    }
    if (action === 'hint' || action === 'create') {
      if (!word(answer)) return fail('answer')
      const words = data.hints
      if (!Array.isArray(words)) return fail('refresh')
      if (!words.length || words.length > 5 || !words.every(word)) return fail('hint')
      if (new Set(words).size !== words.length) return fail('repeat')
      if (words.some((w) => w.includes(answer) || answer.includes(w))) return fail('reveal')
      const check = await judge(env, request.url, answer)
      if (!check) return fail('answer')
      const values = await Promise.all(words.map((w) => check.heat(w)))
      const hints: Hint[] = []
      for (const [i, s] of values.entries()) {
        if (s === null) return fail('word')
        if (s >= 95 && i !== values.length - 1) return fail('finished')
        hints.push({ w: words[i], s })
      }
      const hit = hints[hints.length - 1].s >= 95
      if (!hit && words.length === 5) hints.push({ ...check.auto, a: 1 })
      const done = hit || words.length === 5
      if (action === 'hint') return reply({ hints, done })
      if (!done || typeof data.listed !== 'boolean') return fail('incomplete')
      const now = Math.floor(Date.now() / 1000)
      const quota = await digest(
        'wh:' + Math.floor(now / 86400) + ':' + (request.headers.get('CF-Connecting-IP') || 'local'),
      )
      const code = hex(crypto.getRandomValues(new Uint8Array(16)))
      const p = await db
        .prepare(
          `INSERT INTO wh_puzzles(id,maker,quota,created,answer,hint,heat,listed)
        SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM wh_puzzles WHERE quota=?)<30
        RETURNING seq,id,maker,hint,heat,solves,listed`,
        )
        .bind(code, me, quota, now, answer, JSON.stringify(hints), hints[0].s, Number(data.listed), quota)
        .first<Puzzle>()
      return p ? reply(visible(p, me)) : fail('limit', 429)
    }
    if (!token(id)) return fail('missing', 404)
    if (action === 'close') {
      const result = await db
        .prepare('UPDATE wh_puzzles SET closed=1 WHERE id=? AND maker=? AND closed=0')
        .bind(id, me)
        .run()
      return result.meta.changes ? reply({ closed: true }) : fail('missing', 404)
    }
    const p = await db.prepare('SELECT * FROM wh_puzzles WHERE id=? AND closed=0').bind(id).first<Puzzle>()
    if (!p) return fail('missing', 404)
    if (action === 'get') return reply(visible(p, me))
    if (action !== 'guess' || !word(guess)) return fail('word')
    if (me === p.maker) return fail('own', 403)
    if (guess === p.answer) {
      const player = await digest(id + ':' + key)
      const [_, r] = await db.batch<{ solves: number }>([
        db
          .prepare('INSERT OR IGNORE INTO wh_solves SELECT id,? FROM wh_puzzles WHERE id=? AND closed=0')
          .bind(player, id),
        db.prepare('SELECT solves FROM wh_puzzles WHERE id=? AND closed=0').bind(id),
      ])
      return r.results.length ? reply({ heat: 100, solves: r.results[0].solves }) : fail('missing', 404)
    }
    if (p.hint.startsWith('[')) {
      const check = await judge(env, request.url, p.answer)
      if (!check) return fail('offline', 503)
      const heat = await check.heat(guess)
      return heat === null ? fail('word') : reply({ heat })
    }
    const [a, b] = await Promise.all([lookup(env, request.url, p.answer), lookup(env, request.url, guess)])
    return b && a ? reply({ heat: score(a, b) }) : fail('word')
  } catch {
    return fail('offline', 503)
  }
}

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
const visible = (p: Puzzle, me: string) => ({
  id: p.id,
  seq: p.seq,
  hint: p.hint,
  heat: p.heat,
  solves: p.solves,
  own: p.maker === me,
  listed: !!p.listed,
})
const cache = new Map<number, Record<string, Entry>>()
async function lookup(env: Bindings, url: string, w: string) {
  let h = 0
  for (const c of w) h = Math.imul(h, 31) + c.charCodeAt(0)
  const key = h & 127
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
function score(a: Entry, b: Entry) {
  const x = atob(a[0]),
    y = atob(b[0])
  let xx = 0,
    yy = 0,
    xy = 0
  for (let i = 0; i < 80; i++) {
    for (const shift of [0, 4]) {
      const u = ((x.charCodeAt(i) >> shift) & 15) - 8,
        v = ((y.charCodeAt(i) >> shift) & 15) - 8
      xx += u * u
      yy += v * v
      xy += u * v
    }
  }
  const sim = xy / (Math.sqrt(xx) * Math.sqrt(yy) || 1)
  const n = Math.round(8 + 91 * (1 - Math.exp(-3.9 * Math.max(0, sim))))
  return Math.min(99, a[1] && a[1] === b[1] ? Math.max(52, n + 8) : n)
}
export const onRequestPost: PagesFunction<Bindings> = async ({ env, request }) => {
  if (
    !request.headers.get('content-type')?.startsWith('application/json') ||
    Number(request.headers.get('content-length')) > 1024
  )
    return fail('request')
  const data = await request.json<Record<string, unknown>>().catch(() => null)
  if (!data || !token(data.key)) return fail('request')
  const { key, action, id, guess, answer, hint } = data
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
    if (action === 'create') {
      if (
        !word(answer) ||
        !word(hint) ||
        hint.includes(answer) ||
        answer.includes(hint) ||
        typeof data.listed !== 'boolean'
      )
        return fail('hint')
      const [a, b] = await Promise.all([lookup(env, request.url, answer), lookup(env, request.url, hint)])
      if (!a) return fail('word')
      if (!b?.[1]) return fail('hint')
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
        .bind(code, me, quota, now, answer, hint, score(a, b), Number(data.listed), quota)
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
    const [a, b] = await Promise.all([lookup(env, request.url, p.answer), lookup(env, request.url, guess)])
    return b && a ? reply({ heat: score(a, b) }) : fail('word')
  } catch {
    return fail('offline', 503)
  }
}

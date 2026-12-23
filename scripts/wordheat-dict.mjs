// Repack the CC BY-SA 4.0 word list and BGE-M3 vectors, without puzzle data.
// node scripts/wordheat-dict.mjs /path/to/games/wordheat
import { readFileSync as read, writeFileSync as write, mkdirSync } from 'node:fs'
const dir = process.argv[2],
  words = read(dir + '/ko/vocab.txt', 'utf8')
    .trim()
    .split('\n')
const vectors = read(dir + '/ko/space.bin'),
  pool = JSON.parse(read(dir + '/ko/pool.json'))
if (words.length !== 207106 || vectors.length !== words.length * 80) throw Error('WordHeat dictionary version')
const buckets = Array.from({ length: 128 }, () => ({}))
const root = 'dist/wh-v1/'
mkdirSync(root, { recursive: true })
for (const [i, w] of words.entries()) {
  let h = 0
  for (const c of w) h = Math.imul(h, 31) + c.charCodeAt(0)
  buckets[h & 127][w] = [vectors.subarray(i * 80, i * 80 + 80).toString('base64'), pool[w] || '']
}
buckets.forEach((b, i) => write(root + i + '.json', JSON.stringify(b)))
write(
  root + 'credits.html',
  read(dir + '/credits.html', 'utf8')
    .replace('href="./"', 'href="https://game.cocy.io/wordheat/"')
    .replace(
      '</h1>',
      '</h1><p>단어 온도 한국어 사전을 128개 조각으로 재구성한 서버 채점용 자료입니다. <a href="https://game.cocy.io/wordheat/credits.html">원본 출처</a></p>',
    ),
)

// Match the 30 curated rows in the standalone game. Pack by guess, not by puzzle.
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
const { pct } = await import(pathToFileURL(dir + '/ai.mjs'))
const meta = JSON.parse(read(dir + '/ko/meta.json'))
const hot = {},
  targets = {}
const rules = root + 'rules/'
mkdirSync(rules, { recursive: true })
const tables = meta.secrets.map((w) => {
  const name = createHash('sha256')
    .update('wordheat-v2|' + w)
    .digest('hex')
    .slice(0, 16)
  const row = read(dir + '/ko/rows/' + name + '.bin')
  if (row.length !== words.length) throw Error('row')
  const ranked = meta.reveal[w]
    .filter((v) => !w.includes(v) && !v.includes(w))
    .map((v) => ({ w: v, s: pct(row[words.indexOf(v)]) }))
    .sort((a, b) => b.s - a.s)
  if (!(ranked[0]?.s >= 95)) throw Error(w)
  hot[w] = ranked[0]
  return row
})
function shard(w) {
  let h = 0
  for (const c of w) h = Math.imul(h, 31) + c.charCodeAt(0)
  return h & 127
}
for (const w of Object.keys(pool)) targets[w] = buckets[shard(w)][w]
write(rules + 'live.json', JSON.stringify({ secrets: meta.secrets, hot, targets }))
const mapped = Array.from({ length: 128 }, () => ({}))
for (const [i, w] of words.entries())
  mapped[shard(w)][w] = Buffer.from(tables.map((row) => pct(row[i]))).toString('base64')
mapped.forEach((b, i) => write(rules + i + '.json', JSON.stringify(b)))

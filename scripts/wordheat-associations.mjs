// node scripts/wordheat-associations.mjs /path/to/games/wordheat
// Public game resources only. No user data.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
const root = process.argv[2],
  dir = 'dist/wh-v2/',
  read = (n) => readFileSync(root + '/ko/' + n)
const vocab = String(read('vocab.txt')).trim().split('\n')
const data = read('relations.bin'),
  clues = JSON.parse(read('clues.json')),
  pool = JSON.parse(read('pool.json'))
const stride = 3968
if (vocab.length !== 207106 || data.length !== vocab.length + Object.keys(pool).length * stride)
  throw Error('table')
const shards = Array.from({ length: 128 }, () => ({}))
function bucket(s) {
  let h = 0
  for (const c of s) h = Math.imul(h, 31) + c.charCodeAt(0)
  return h & 127
}
vocab.forEach((w, i) => {
  shards[bucket(w)][w] = data[i] ? i : -1
})
for (const list of Object.values(clues)) for (const w of list) shards[bucket(w)][w] ??= -2
const rows = Array.from({ length: 32 }, () => ({}))
Object.keys(pool).forEach((a, i) => {
  if (!clues[a] || clues[a].length < 4 || clues[a].includes('임시')) throw Error(a)
  const k = vocab.length + i * stride
  rows[bucket(a) & 31][a] = data.subarray(k, k + stride).toString('base64')
})
mkdirSync(dir, { recursive: true })
shards.forEach((x, i) => writeFileSync(dir + i + '.json', JSON.stringify(x)))
rows.forEach((x, i) => writeFileSync(dir + 'r' + i + '.json', JSON.stringify(x)))
writeFileSync(dir + 'clues.json', JSON.stringify(clues))
writeFileSync(
  dir + 'credits.html',
  String(readFileSync(root + '/credits.html')).replace('href="./"', 'href="https://game.cocy.io/wordheat/"'),
)
mkdirSync('shared', { recursive: true })
copyFileSync(root + '/association.mjs', 'shared/association.mjs')

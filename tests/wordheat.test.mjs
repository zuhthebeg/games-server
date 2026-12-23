// Run against wrangler pages dev with migrations/006_wordheat.sql applied locally.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
const key = () => randomBytes(16).toString('hex'),
  owner = key(),
  a = key(),
  b = key()
const post = async (key, action, data = {}, status = 200) => {
  const r = await fetch('http://127.0.0.1:8973/api/wordheat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, action, ...data }),
  })
  const x = await r.json()
  assert.equal(r.status, status, JSON.stringify(x))
  assert.ok(!JSON.stringify(x).includes('바다') && !JSON.stringify(x).includes(owner))
  return x
}
await post(owner, 'create', { answer: '바다', hint: '바다', listed: true }, 400)
const check = (hints, status = 200, action = 'hint') =>
  post(owner, action, { answer: '바다', hints, listed: true }, status)
assert.equal((await check(['여름'])).done, false)
assert.equal((await check(['여름'], 400, 'create')).error, 'incomplete')
assert.equal((await check(['여름', '여름'], 400)).error, 'repeat')
assert.equal((await check(['바다표범'], 400)).error, 'reveal')
assert.equal((await check(['파도', '여름'], 400)).error, 'finished')
assert.equal((await check(['쀏쀏쀏'], 400)).error, 'word')
assert.equal((await check(['갯벌'])).done, false)
const done = await check(['여름', '해수욕장'])
assert.equal(done.done, true)
assert.deepEqual(done.hints, [
  { w: '여름', s: 78 },
  { w: '해수욕장', s: 95 },
])
const five = ['의자', '연필', '우유', '축구', '학교']
assert.equal((await check([...five.slice(0, 4), '파도'])).hints.length, 5)
const auto = await check(five)
assert.deepEqual(auto.hints.at(-1), { w: '해변', s: 99, a: 1 })
assert.equal(auto.hints.length, 6)
const { id } = await check(['여름', '해수욕장'], 200, 'create')
assert.deepEqual((await post(b, 'get', { id })).hints, done.hints)
const privateOne = await post(owner, 'create', { answer: '바다', hints: five, listed: false })
assert.deepEqual(privateOne.hints, auto.hints)
const list = (await post(a, 'list')).items
assert.ok(list.some((i) => i.id === id) && !list.some((i) => i.id === privateOne.id))
assert.equal((await post(owner, 'list', { mine: true })).items.length, 2)
assert.ok(!(await post(a, 'get', { id: privateOne.id })).own)
await post(a, 'close', { id }, 404)
await post(owner, 'guess', { id, guess: '바다' }, 403)
await post(a, 'guess', { id, guess: '쀏쀏쀏' }, 400)
const warm = await post(a, 'guess', { id, guess: '파도' })
assert.equal(warm.heat, 99)
assert.equal((await post(a, 'guess', { id, guess: '여름' })).heat, list.find((p) => p.id === id).heat)
assert.equal((await post(a, 'guess', { id, guess: '해변' })).heat, 99)
await Promise.all(
  [a, a, b].map((k) => post(k, 'guess', { id, guess: '바다' }).then((v) => assert.equal(v.heat, 100))),
)
assert.equal((await post(a, 'get', { id })).solves, 2)
await post(owner, 'close', { id })
await post(a, 'get', { id }, 404)
await post(a, 'guess', { id, guess: '바다' }, 404)
await post(owner, 'close', { id: privateOne.id })
console.log('PASS list, privacy, owner, guess, unique, close', warm)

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
const { id } = await post(owner, 'create', { answer: '바다', hint: '여름', listed: true })
const privateOne = await post(owner, 'create', { answer: '바다', hint: '여름', listed: false })
const list = (await post(a, 'list')).items
assert.ok(list.some((i) => i.id === id) && !list.some((i) => i.id === privateOne.id))
assert.equal((await post(owner, 'list', { mine: true })).items.length, 2)
assert.ok(!(await post(a, 'get', { id: privateOne.id })).own)
await post(a, 'close', { id }, 404)
await post(owner, 'guess', { id, guess: '바다' }, 403)
await post(a, 'guess', { id, guess: '쀏쀏쀏' }, 400)
const warm = await post(a, 'guess', { id, guess: '파도' })
assert.equal(warm.heat, 80)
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

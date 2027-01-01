// Shared with the public puzzle scorer. Keep host guesses independent of editorial answers.
export function estimateScore(base, same, covered, q) {
  if (!covered) return Math.min(78, Math.round(8 + 94 * Math.max(0, base) + (same ? 7 : 0)))
  const score =
    q === undefined ? 8 + Math.max(0, base) * 25 : 4 + 1.53 * q + Math.min(3, Math.max(0, base) * 6)
  return Math.min(82, Math.round(score + (same ? 6 : 0)))
}
const levels = [92, 89, 86, 79, 74, 67, 60, 55, 50]
export function associate(v, a, b, clues, topic) {
  if (v === null || v === 100) return v
  const j = clues[a]?.indexOf(b) ?? -1
  if (j >= 0) return Math.max(v, levels[j] ?? 50)
  if (clues[b]?.includes(a)) return Math.max(v, 70)
  if (b === topic) return Math.max(v, 76)
  return v
}
export function frequent(byte, i) {
  return 86 * (0.08 + 0.035 * ((byte >> ((i & 1) * 4)) & 15))
}
export function unpack(table, offset, count) {
  const map = new Map()
  for (let j = 0, k = offset; j < count; j++, k += 3) {
    const wi = table[k] + 256 * table[k + 1] + 65536 * (table[k + 2] >> 6)
    map.set(wi, table[k + 2] & 63)
  }
  return map
}
export const HOT = 84,
  GOAL = 95
export function pct(v) {
  v = v | 0
  if (v >= 100) return 100
  if (v >= HOT) return Math.min(99, GOAL + Math.round(((v - HOT) * 4) / (93 - HOT)))
  return Math.max(0, Math.round((v * (GOAL - 1)) / (HOT - 1)))
}

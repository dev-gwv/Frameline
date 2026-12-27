/**
 * The arithmetic of putting faces with people (no imports, so scripts can run it too). A person is the sum of their
 * faces' embeddings, and a face is compared with that average, never with one single earlier face.
 *
 * Why (measured 27 Dec on 26,430 real faces of 30 galleries): two different people score 0.42 or more in about 2% of
 * pairs, so "joins the most similar earlier face" chained strangers together -- 6.6% of people's photos held the same
 * "person" twice -- and a selfie got its own group back only 61% of the time. Against averages, with the limits below,
 * it is about 89%, and someone who isn't in the gallery gets a stranger's photos about 4% of the time instead of 12.5%.
 */

/** A new face joins a person at this similarity to their average face. */
export const JOIN = 0.5
/** Two people become one at this similarity between their averages. */
export const MERGE = 0.7
/** A selfie is this person: surely from SURE; from MAYBE only when nobody else comes within LEAD of them. */
export const SURE = 0.55
export const MAYBE = 0.42
export const LEAD = 0.1

export interface FaceGroup { id: string; sum: Float32Array }

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s }

/** Cosine similarity; 0 for vectors that can't be compared. */
export function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0
  const n = Math.sqrt(dot(a, a) * dot(b, b))
  return n ? dot(a, b) / n : 0
}

export function addFace(group: FaceGroup, embedding: ArrayLike<number>): void {
  for (let i = 0; i < group.sum.length; i++) group.sum[i]! += embedding[i]!
}

/**
 * Who each face of ONE photo belongs to: the best pairs first, and never the same person twice, since two faces in
 * one photo are two people. `null` = nobody yet.
 */
export function placeFaces(groups: readonly FaceGroup[], faces: readonly ArrayLike<number>[]): (FaceGroup | null)[] {
  const pairs: { face: number; group: FaceGroup; score: number }[] = []
  faces.forEach((f, face) => { for (const group of groups) { const score = similarity(f, group.sum); if (score >= JOIN) pairs.push({ face, group, score }) } })
  pairs.sort((a, b) => b.score - a.score)
  const out: (FaceGroup | null)[] = faces.map(() => null)
  const taken = new Set<FaceGroup>()
  for (const p of pairs) if (!out[p.face] && !taken.has(p.group)) { out[p.face] = p.group; taken.add(p.group) }
  return out
}

/** Pairs of people similar enough to be one, the closest first. `among`: only pairs with one of these ids. */
export function mergeCandidates<G extends FaceGroup>(groups: readonly G[], among?: ReadonlySet<string>): [G, G][] {
  const out: { a: G; b: G; score: number }[] = []
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const a = groups[i]!, b = groups[j]!
      if (among && !among.has(a.id) && !among.has(b.id)) continue
      const score = similarity(a.sum, b.sum)
      if (score >= MERGE) out.push({ a, b, score })
    }
  }
  return out.sort((x, y) => y.score - x.score).map(({ a, b }) => [a, b])
}

/** The person a selfie shows, or null. `atLeast` can only make it stricter. */
export function whoIs<G extends FaceGroup>(groups: readonly G[], selfie: ArrayLike<number>, atLeast = 0): G | null {
  const ranked = groups.map((group) => ({ group, score: similarity(selfie, group.sum) })).sort((a, b) => b.score - a.score)
  const best = ranked[0]
  if (!best || best.score < Math.max(MAYBE, atLeast)) return null
  if (best.score >= SURE) return best.group
  // The runner-up may be the same person split in two: that says nothing against the match.
  const other = ranked.slice(1).find((r) => best.score - r.score >= LEAD || similarity(r.group.sum, best.group.sum) < JOIN)
  return !other || best.score - other.score >= LEAD ? best.group : null
}

export function packSum(sum: Float32Array): string {
  let s = ''
  for (const b of new Uint8Array(sum.buffer, sum.byteOffset, sum.byteLength)) s += String.fromCharCode(b)
  return btoa(s)
}

export function unpackSum(packed: string): Float32Array {
  const s = atob(packed)
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
  return new Float32Array(bytes.buffer)
}

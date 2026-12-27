import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { getDb, schema } from '../src/db/client'
import { assignPeople, loadGroups, mergePeople, recountPeople, type ClusterMemory } from '../src/services/clustering'
import { packSum, placeFaces, unpackSum, whoIs, type FaceGroup } from '../src/services/face-groups'
import { matchFaces } from '../src/services/faces'

/** Faces found by the processor used to have no person, so People, face privacy and "own" downloads were empty. */

const unit = (v: number[]) => { const n = Math.hypot(...v); return v.map((x) => x / n) }
const A = unit([1, 0.1, 0, 0])
const A2 = unit([1, 0.15, 0.05, 0]) // the same person in another photo
const B = unit([0, 0, 1, 0.2]) // someone else
const group = (id: string, v: number[]): FaceGroup => ({ id, sum: Float32Array.from(v) })

/** An empty event with photos to hang faces on (the sample ones have people without an average face). */
async function eventWithPhotos(id: string, photos: string[]) {
  const db = getDb(env.DB)
  const [ev] = await db.select().from(schema.events).where(eq(schema.events.id, 'ev_riya')).limit(1)
  const [ph] = await db.select().from(schema.photos).where(eq(schema.photos.eventId, 'ev_riya')).limit(1)
  const [al] = await db.select().from(schema.albums).where(eq(schema.albums.eventId, 'ev_riya')).limit(1)
  await db.insert(schema.events).values({ ...ev!, id, shortId: id.toUpperCase() }).run()
  await db.insert(schema.albums).values({ ...al!, id: `${id}_al`, eventId: id, kind: 'album', deletedAt: null }).run()
  for (const p of photos) await db.insert(schema.photos).values({ ...ph!, id: p, eventId: id, albumId: `${id}_al`, faces: [], hidden: false, status: 'ready', deletedAt: null, reviewStatus: null }).run()
}
/** What applyResult does with a photo's faces. */
async function photo(eventId: string, photoId: string, faces: number[][], memory: ClusterMemory = new Map()) {
  const db = getDb(env.DB)
  const ids = await assignPeople(env, eventId, faces.map((embedding) => ({ embedding })), memory)
  for (const [i, personId] of ids.entries()) await db.insert(schema.faces).values({ id: `${photoId}_f${i}`, photoId, eventId, personId, box: [0, 0, 1, 1], vectorId: null }).run()
  await db.update(schema.photos).set({ faces: ids.map((personId) => ({ personId, box: [0, 0, 1, 1] as [number, number, number, number] })) }).where(eq(schema.photos.id, photoId)).run()
  return ids
}

describe('face groups', () => {
  it('compares with the average face, so one stray likeness does not join two people', () => {
    // 0.45 to each: accepted by the old limit (0.42 to any single face), which chained strangers together.
    const near = unit([0.45, 0.893, 0, 0])
    expect(placeFaces([group('a', [5, 0, 0, 0])], [near])).toEqual([null])
    expect(placeFaces([group('a', [5, 0, 0, 0])], [A])[0]?.id).toBe('a')
  })

  it('never puts two faces of one photo with the same person: the closest gets it', () => {
    const got = placeFaces([group('a', [1, 0.1, 0, 0])], [unit([1, 0.8, 0, 0]), A])
    expect(got.map((g) => g?.id ?? null)).toEqual([null, 'a'])
  })

  it('takes an unclear selfie only when one person stands out', () => {
    const selfie = [0.46, 0.2, 0, Math.sqrt(1 - 0.46 ** 2 - 0.2 ** 2)]
    const a = group('a', [1, 0, 0, 0])
    expect(whoIs([a, group('b', [0, 1, 0, 0])], selfie)?.id).toBe('a')
    const torn = [0.46, 0.42, 0, Math.sqrt(1 - 0.46 ** 2 - 0.42 ** 2)]
    expect(whoIs([a, group('b', [0, 1, 0, 0])], torn)).toBeNull()
    expect(whoIs([a], [0.3, 0, 0, Math.sqrt(1 - 0.09)])).toBeNull()
    expect(whoIs([a], selfie, 0.6)).toBeNull() // asked to be stricter
    expect(whoIs([], selfie)).toBeNull()
  })

  it('does not let the same person split in two count against the match', () => {
    const selfie = [0.5, 0, 0, Math.sqrt(0.75)]
    expect(whoIs([group('a', [1, 0, 0, 0]), group('a-side', unit([0.9, 0.436, 0, 0]))], selfie)?.id).toBe('a')
  })

  it('keeps an average face exactly', () => {
    const v = Float32Array.from({ length: 128 }, (_, i) => Math.sin(i) * 3)
    expect(unpackSum(packSum(v))).toEqual(v)
  })
})

describe('face clustering', () => {
  it('puts the same face together and different faces apart, across batches', async () => {
    await eventWithPhotos('ev_fc1', ['fc1_1', 'fc1_2'])
    const [a, b] = await photo('ev_fc1', 'fc1_1', [A, B])
    const [a2] = await photo('ev_fc1', 'fc1_2', [A2]) // a new batch: nothing remembered, nothing in Vectorize
    expect(a).not.toBe(b)
    expect(a2).toBe(a)
    const [person] = await getDb(env.DB).select().from(schema.people).where(eq(schema.people.id, a!))
    expect(person).toMatchObject({ eventId: 'ev_fc1', name: null })
  })

  it('joins people that two batches made at once, and photos follow', async () => {
    await eventWithPhotos('ev_fc2', ['fc2_1', 'fc2_2'])
    const one: ClusterMemory = new Map([['ev_fc2', { groups: [], touched: new Set() }]])
    const two: ClusterMemory = new Map([['ev_fc2', { groups: [], touched: new Set() }]])
    const [a] = await photo('ev_fc2', 'fc2_1', [A], one)
    const [a2] = await photo('ev_fc2', 'fc2_2', [A2], two)
    expect(a2).not.toBe(a)
    expect(await mergePeople(env, 'ev_fc2', new Set([a2!]))).toBe(1)
    const db = getDb(env.DB)
    const people = await db.select().from(schema.people).where(eq(schema.people.eventId, 'ev_fc2'))
    expect(people).toHaveLength(1)
    const photos = await db.select({ faces: schema.photos.faces }).from(schema.photos).where(eq(schema.photos.eventId, 'ev_fc2'))
    expect(photos.map((p) => p.faces[0]!.personId)).toEqual([people[0]!.id, people[0]!.id])
    // The other batch still remembers the person who is gone: it reads them again instead of writing to nobody.
    const [again] = await assignPeople(env, 'ev_fc2', [{ embedding: A }], a === people[0]!.id ? two : one)
    expect(again).toBe(people[0]!.id)
  })

  it('never joins two people who are in one photo together', async () => {
    await eventWithPhotos('ev_fc3', ['fc3_1'])
    const ids = await photo('ev_fc3', 'fc3_1', [A, A2]) // twins
    expect(new Set(ids).size).toBe(2)
    expect(await mergePeople(env, 'ev_fc3')).toBe(0)
  })

  it('finds a guest by their average face, and nobody for a stranger', async () => {
    await eventWithPhotos('ev_fc4', ['fc4_1', 'fc4_2', 'fc4_3'])
    const [a] = await photo('ev_fc4', 'fc4_1', [A, B])
    await photo('ev_fc4', 'fc4_2', [A2])
    await photo('ev_fc4', 'fc4_3', [B])
    const mine = await matchFaces(env, 'ev_fc4', 'selfie', A)
    expect(mine.personId).toBe(a)
    expect([...mine.photoIds].sort()).toEqual(['fc4_1', 'fc4_2'])
    expect(await matchFaces(env, 'ev_fc4', 'selfie', unit([0, 1, 0, 0]))).toEqual({ personId: null, photoIds: [] })
    await expect(matchFaces(env, 'ev_fc4', 'selfie', [1, 0])).rejects.toMatchObject({ status: 422 })
  })

  it('recounts photos and drops unnamed people left empty, but not ones another batch is just writing', async () => {
    await eventWithPhotos('ev_fc5', ['fc5_1'])
    const [kept] = await photo('ev_fc5', 'fc5_1', [A])
    await assignPeople(env, 'ev_fc5', [{ embedding: B }], new Map())
    await recountPeople(env, ['ev_fc5'])
    expect(await loadGroups(env, 'ev_fc5')).toHaveLength(2)
    await recountPeople(env, ['ev_fc5'], -1000)
    const left = await getDb(env.DB).select().from(schema.people).where(eq(schema.people.eventId, 'ev_fc5'))
    expect(left.map((p) => [p.id, p.photoCount])).toEqual([[kept, 1]])
  })
})

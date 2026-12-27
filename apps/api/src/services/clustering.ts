import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { hash, tone } from '@frameline/shared'
import type { Env } from '../env'
import { getDb, schema } from '../db/client'
import { newId, nowIso } from '../lib/ids'
import { inIds } from '../lib/sql'
import { addFace, mergeCandidates, packSum, placeFaces, unpackSum, type FaceGroup } from './face-groups'

/**
 * Face clustering: every face the processor finds is put with a person in its event, so People, face privacy
 * and "own photos" downloads work. The rules and their limits are in face-groups.ts; this file keeps them in D1
 * (`people.face_sum`), which, unlike Vectorize, shows a face the moment it is written.
 */

/** People of the events in this queue batch, and which of them got a face. */
export type ClusterMemory = Map<string, { groups: FaceGroup[]; touched: Set<string> }>

/** The people of an event with their average faces. Seeded people have none. */
export async function loadGroups(env: Env, eventId: string): Promise<FaceGroup[]> {
  const p = schema.people
  const rows = await getDb(env.DB).select({ id: p.id, sum: p.faceSum }).from(p).where(and(eq(p.eventId, eventId), isNotNull(p.faceSum)))
  return rows.map((r) => ({ id: r.id, sum: unpackSum(r.sum!) }))
}

/** Puts the faces of one photo with people (new, unnamed ones where nobody fits); returns a person id per face. */
export async function assignPeople(env: Env, eventId: string, faces: { embedding: number[] }[], memory: ClusterMemory): Promise<string[]> {
  if (!faces.length) return []
  const db = getDb(env.DB)
  const p = schema.people
  const known = memory.get(eventId) ?? { groups: await loadGroups(env, eventId), touched: new Set<string>() }
  memory.set(eventId, known)
  let placed = placeFaces(known.groups, faces.map((f) => f.embedding))
  // Another batch may have merged a person away since these were read: read them again.
  const ids = placed.filter((g) => g !== null).map((g) => g.id)
  if (ids.length && (await db.select({ id: p.id }).from(p).where(inIds(p.id, ids))).length < ids.length) {
    known.groups = await loadGroups(env, eventId)
    placed = placeFaces(known.groups, faces.map((f) => f.embedding))
  }
  const now = nowIso()
  const out: string[] = []
  const writes = placed.map((group, i) => {
    const embedding = faces[i]!.embedding
    if (group) {
      addFace(group, embedding)
      out.push(group.id)
      return db.update(p).set({ faceSum: packSum(group.sum) }).where(eq(p.id, group.id))
    }
    const fresh: FaceGroup = { id: newId('per'), sum: Float32Array.from(embedding) }
    known.groups.push(fresh)
    out.push(fresh.id)
    return db.insert(p).values({ id: fresh.id, eventId, name: null, photoCount: 0, tone: tone(hash(fresh.id)), createdAt: now, faceSum: packSum(fresh.sum) })
  })
  const [first, ...rest] = writes
  await db.batch([first!, ...rest])
  for (const id of out) known.touched.add(id)
  return out
}

/** Most pairs looked at after one batch; the next batch goes on. */
const MAX_MERGES = 50

/**
 * Joins people who turn out to be one: photos worked on at the same time, or a side view that only later met the front
 * view. Never two people seen in the same photo, nor two the studio named. Only pairs with someone in `touched`.
 */
export async function mergePeople(env: Env, eventId: string, touched?: ReadonlySet<string>): Promise<number> {
  const db = getDb(env.DB)
  const p = schema.people
  const pairs = mergeCandidates(await loadGroups(env, eventId), touched).slice(0, MAX_MERGES)
  if (!pairs.length) return 0
  const rows = new Map((await db.select({ id: p.id, name: p.name, photoCount: p.photoCount, createdAt: p.createdAt }).from(p).where(inIds(p.id, pairs.flat().map((g) => g.id)))).map((r) => [r.id, r]))
  const done = new Set<string>()
  let merged = 0
  for (const [a, b] of pairs) {
    const ra = rows.get(a.id), rb = rows.get(b.id)
    if (!ra || !rb || done.has(a.id) || done.has(b.id) || (ra.name && rb.name)) continue
    const together = await db.get(sql`SELECT 1 AS hit FROM faces x JOIN faces y ON y.photo_id = x.photo_id WHERE x.person_id = ${a.id} AND y.person_id = ${b.id} LIMIT 1`)
    if (together) continue
    // The named one stays, else the one with more photos: guests' links and saved matches point at it.
    const aStays = ra.name ? true : rb.name ? false : ra.photoCount !== rb.photoCount ? ra.photoCount > rb.photoCount : ra.createdAt <= rb.createdAt
    const [keep, gone] = aStays ? [a, b] : [b, a]
    addFace(keep, gone.sum)
    await db.batch([
      db.update(schema.photos).set({ faces: sql`replace(${schema.photos.faces}, ${gone.id}, ${keep.id})` }).where(sql`${schema.photos.id} IN (SELECT photo_id FROM faces WHERE person_id = ${gone.id})`),
      db.update(schema.faces).set({ personId: keep.id }).where(eq(schema.faces.personId, gone.id)),
      db.update(p).set({ faceSum: packSum(keep.sum) }).where(eq(p.id, keep.id)),
      db.delete(p).where(eq(p.id, gone.id)),
    ])
    done.add(a.id).add(b.id)
    merged++
  }
  return merged
}

/** Younger people without photos may be ones another batch is just writing. */
const EMPTY_AFTER_MS = 15 * 60_000

/**
 * Recounts each person's photos in these events and drops unnamed people left with none (after re-indexing). Only
 * after a while: a person is written just before their first face, and another batch's recount deleted them in
 * between (1,120 faces pointed at nobody, 27 Dec).
 */
export async function recountPeople(env: Env, eventIds: string[], emptyAfterMs = EMPTY_AFTER_MS): Promise<void> {
  if (!eventIds.length) return
  const db = getDb(env.DB)
  const events = sql.join(eventIds.map((id) => sql`${id}`), sql`, `)
  await db.run(sql`UPDATE people SET photo_count = (SELECT COUNT(DISTINCT photo_id) FROM faces WHERE faces.person_id = people.id)
    WHERE event_id IN (${events})`)
  await db.run(sql`DELETE FROM people WHERE photo_count = 0 AND name IS NULL AND created_at <= ${new Date(Date.now() - emptyAfterMs).toISOString()}
    AND NOT EXISTS (SELECT 1 FROM faces WHERE faces.person_id = people.id)
    AND event_id IN (${events})`)
}

import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import { hash } from '@frameline/shared'
import type { Env } from '../env'
import { getDb, schema } from '../db/client'
import { PayloadTooLarge, ServiceUnavailable, UnsupportedMediaType, ValidationFailed } from '../lib/errors'
import { vectorIndex } from './vectors'
import { loadGroups } from './clustering'
import { whoIs } from './face-groups'
import { embedSelfie, ProcessingRejected, ProcessorBusy } from './processor'

/** Photos a guest may see: not hidden, processed, not in the trash, and not waiting for (or failed) review. */
export const visiblePhotos = (p = schema.photos): SQL => and(eq(p.hidden, false), eq(p.status, 'ready'), isNull(p.deletedAt), or(isNull(p.reviewStatus), eq(p.reviewStatus, 'approved')))!

/** Selfie images a guest may send (their browser shrinks them to ≤ 1280 px JPEG first). */
export const SELFIE_MAX_BYTES = 8 * 1024 * 1024
const SELFIE_TYPES = /^image\/(jpeg|png|webp)\b/

export type SelfieSearch = { faceFound: boolean; reason?: 'no_face'; personId: string | null; photoIds: string[] }

/**
 * Find my photos from the selfie image itself: the processor finds the face (the biggest, when there are several)
 * and its embedding with the same models as the event's photos, then the usual match. The image is never stored.
 * Without a processor, development and tests match deterministically on the image's bytes; production says
 * face search is unavailable.
 */
export async function searchBySelfie(env: Env, eventId: string, image: Uint8Array, contentType: string, minScore = 0.5): Promise<SelfieSearch> {
  if (!SELFIE_TYPES.test(contentType)) throw new UnsupportedMediaType('Send the selfie as a JPEG, PNG or WebP image.')
  if (!image.byteLength) throw new ValidationFailed([{ field: '(body)', in: 'body', message: 'No image', code: 'required' }])
  if (image.byteLength > SELFIE_MAX_BYTES) throw new PayloadTooLarge(SELFIE_MAX_BYTES)
  let found: Awaited<ReturnType<typeof embedSelfie>>
  try {
    found = await embedSelfie(env, image, contentType)
  } catch (err) {
    if (err instanceof ProcessingRejected) return { faceFound: false, reason: 'no_face', personId: null, photoIds: [] }
    if (err instanceof ProcessorBusy) throw new ServiceUnavailable('Lots of photos are being processed right now. Try again in a minute.', 'face_search_busy')
    console.error(JSON.stringify({ level: 'error', msg: 'selfie embed failed', error: String(err) }))
    throw new ServiceUnavailable('Face search is not available right now.', 'face_search_unavailable')
  }
  if (!found) {
    if (env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'test') {
      let sum = 0
      for (let i = 0; i < image.byteLength; i += 97) sum = (sum * 31 + image[i]!) >>> 0
      return { faceFound: true, ...await matchFaces(env, eventId, `selfie:${image.byteLength}:${sum}`, undefined, minScore) }
    }
    throw new ServiceUnavailable('Face search is not available right now.', 'face_search_unavailable')
  }
  const area = (b: [number, number, number, number]) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1])
  const face = [...found.faces].sort((a, b) => area(b.box) - area(a.box))[0]
  if (!face) return { faceFound: false, reason: 'no_face', personId: null, photoIds: [] }
  return { faceFound: true, ...await matchFaces(env, eventId, 'selfie', face.embedding, minScore) }
}

const chunk = <T,>(xs: T[], n = 80): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))

/**
 * Face match inside one event. With an embedding: the person whose average face fits it (services/face-groups.ts), or
 * Vectorize (namespace = event id) while the event has people without an average; in development/test a deterministic fallback on `key` (unnamed people first, hash(key) % n — same as the mock).
 */
export async function matchFaces(env: Env, eventId: string, key: string, embedding?: number[], minScore = 0.5): Promise<{ personId: string | null; photoIds: string[] }> {
  const db = getDb(env.DB)
  const dev = env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'test'
  const index = vectorIndex(env)
  let personId: string | null = null
  let photoIds: string[] = []
  const groups = embedding ? await loadGroups(env, eventId) : []
  const averaged = groups.length > 0 && !(await db.select({ id: schema.people.id }).from(schema.people).where(and(eq(schema.people.eventId, eventId), isNull(schema.people.faceSum))).limit(1)).length
  if (embedding && averaged) {
    if (groups[0]!.sum.length !== embedding.length) throw new ValidationFailed([{ field: 'embedding', in: 'body', message: 'Embedding has the wrong number of dimensions for this index', code: 'dimension_mismatch' }])
    // 0.5 is what everyone sends; only a higher value asks for something stricter.
    personId = whoIs(groups, embedding, minScore > 0.5 ? minScore : 0)?.id ?? null
    if (!personId) return { personId: null, photoIds: [] }
  } else if (index && embedding) {
    let result: VectorizeMatches
    try {
      result = await index.query(embedding, { topK: 100, namespace: eventId, returnMetadata: 'none', returnValues: false })
    } catch (err) {
      if (/dimension/i.test(String(err))) throw new ValidationFailed([{ field: 'embedding', in: 'body', message: 'Embedding has the wrong number of dimensions for this index', code: 'dimension_mismatch' }])
      throw new ServiceUnavailable('Face search is not available right now.', 'face_search_unavailable')
    }
    const ids = result.matches.filter((mt) => mt.score >= minScore).map((mt) => mt.id)
    const faces: { photoId: string; personId: string | null }[] = []
    for (const part of chunk(ids)) faces.push(...await db.select({ photoId: schema.faces.photoId, personId: schema.faces.personId }).from(schema.faces).where(and(eq(schema.faces.eventId, eventId), inArray(schema.faces.vectorId, part))))
    const votes = new Map<string, number>()
    for (const f of faces) if (f.personId) votes.set(f.personId, (votes.get(f.personId) ?? 0) + 1)
    personId = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
    photoIds = [...new Set(faces.map((f) => f.photoId))]
  } else if (dev) {
    const people = await db.select({ id: schema.people.id, name: schema.people.name }).from(schema.people).where(eq(schema.people.eventId, eventId)).orderBy(asc(schema.people.id))
    const unnamed = people.filter((p) => !p.name)
    const pool = unnamed.length ? unnamed : people
    if (pool.length) personId = pool[hash(key) % pool.length].id
  } else {
    throw new ServiceUnavailable('Face search is not available right now.', 'face_search_unavailable')
  }
  const p = schema.photos
  const albumsSql = sql`${p.albumId} IN (SELECT id FROM albums WHERE event_id = ${eventId} AND kind = 'album' AND deleted_at IS NULL)`
  if (personId) {
    const rows = await db.select({ id: p.id }).from(p).where(and(eq(p.eventId, eventId), visiblePhotos(p), albumsSql, sql`${p.id} IN (SELECT photo_id FROM faces WHERE person_id = ${personId})`)).orderBy(asc(p.capturedAt))
    photoIds = rows.map((r) => r.id)
  } else if (photoIds.length) {
    // Vector hits with no person behind them (faces indexed before clustering, services/clustering.ts). These came straight
    // from the faces table and were returned as they were, so a hidden, trashed or unreviewed photo (or one in
    // a guest-upload or store album) reached a guest through a selfie. Same rules as a person's photos.
    const rows: { id: string; at: string }[] = []
    for (const part of chunk(photoIds)) {
      rows.push(...await db.select({ id: p.id, at: p.capturedAt }).from(p).where(and(eq(p.eventId, eventId), visiblePhotos(p), albumsSql, inArray(p.id, part))))
    }
    photoIds = rows.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map((r) => r.id)
  } else if (dev) {
    const rows = await db.select({ id: p.id }).from(p).where(and(eq(p.eventId, eventId), visiblePhotos(p), albumsSql)).orderBy(asc(p.capturedAt))
    photoIds = rows.filter((r) => hash(`${r.id}:${key}`) % 8 === 0).map((r) => r.id)
  }
  return { personId, photoIds }
}

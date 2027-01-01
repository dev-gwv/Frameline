import { and, eq, ne } from 'drizzle-orm'
import type { DB } from '../db/client'
import type { Env } from '../env'
import { schema } from '../db/client'
import { AppError } from '../lib/errors'
import { driveOnly, needsStoragePlan } from './storage-plan'

/**
 * Two kinds of gallery (owner, 1 Jan 2027), never mixed:
 * - `drive`: photos come from Google Drive only. Full-size files stay there, Frameline keeps the 2048 px copy.
 * - `computer`: photos are uploaded and Frameline keeps the full-size files.
 * Unset (null) is either a gallery from before the split, which keeps taking both, or a new one nobody has chosen for yet
 * (Studio AutoPilot makes those): its first photos decide.
 */
export type PhotosFrom = 'drive' | 'computer'
type EventRow = typeof schema.events.$inferSelect

/** Whether the studio has put photos in the event, the trash included (guests' own photos don't count). */
async function hasPhotos(db: DB, eventId: string): Promise<boolean> {
  const p = schema.photos
  const [one] = await db.select({ id: p.id }).from(p).where(and(eq(p.eventId, eventId), ne(p.source, 'guest'))).limit(1)
  return !!one
}

export const driveGallery = () => new AppError(409, 'drive_gallery', 'This is a Drive gallery', 'Its photos come from Google Drive only. Import them from Drive, or make a storage gallery to upload from a computer.')
const storageGallery = () => new AppError(409, 'storage_gallery', 'This is a storage gallery', 'Its photos are uploaded from a computer. Make a Drive gallery to import from Google Drive.')

/**
 * Checks that photos from `from` may go into this event, and returns what to save on it when they decide its kind
 * (null: nothing to save). Call `saveKind` once the photos are really on their way.
 */
export async function kindFor(env: Env, db: DB, ev: EventRow, from: PhotosFrom): Promise<Partial<EventRow> | null> {
  if (ev.photosFrom) {
    if (ev.photosFrom === from) return null
    throw from === 'computer' ? driveGallery() : storageGallery()
  }
  // Uploads into the studio's own Drive belong to galleries from before the split: left as they are.
  if (from === 'computer' && ev.originalsIn === 'drive') return null
  if (await hasPhotos(db, ev.id)) return null
  if (from === 'computer' && await driveOnly(env, db, ev.studioId)) throw driveGallery()
  return kindPatch(from)
}

export const kindPatch = (from: PhotosFrom) => ({ photosFrom: from, originalsIn: from === 'drive' ? 'drive' as const : 'frameline' as const })

export async function saveKind(db: DB, ev: EventRow, patch: Partial<EventRow> | null): Promise<void> {
  if (!patch) return
  await db.update(schema.events).set(patch).where(eq(schema.events.id, ev.id)).run()
  Object.assign(ev, patch)
}

/** The studio changes its mind: only while the gallery is empty and nothing is on its way in. */
export async function changeKind(env: Env, db: DB, ev: EventRow, from: PhotosFrom): Promise<void> {
  if (ev.photosFrom === from) return
  if (from === 'computer' && await driveOnly(env, db, ev.studioId)) throw needsStoragePlan('Uploading from a computer comes with a Frameline plan.')
  const i = schema.driveImports
  const u = schema.uploads
  const [running] = await db.select({ id: i.id }).from(i).where(and(eq(i.eventId, ev.id), eq(i.status, 'running'))).limit(1)
  const [pending] = await db.select({ id: u.id }).from(u).where(and(eq(u.eventId, ev.id), eq(u.status, 'pending'))).limit(1)
  if (running || pending || await hasPhotos(db, ev.id)) {
    throw new AppError(409, 'gallery_not_empty', 'This gallery already has photos', 'The kind of gallery can be changed only while it is empty. Make a new gallery instead.')
  }
  await saveKind(db, ev, kindPatch(from))
}

import { and, eq, sql } from 'drizzle-orm'
import type { DB } from '../db/client'
import type { Env } from '../env'
import { schema } from '../db/client'
import { AppError } from '../lib/errors'
import { STUDIO_AUTOPILOT } from './partner'

/**
 * Who may keep full-size files with Frameline (owner, 31 Dec). Studio AutoPilot studios get galleries made from their
 * own Google Drive: the full-size photo stays there and Frameline keeps the 2048 px copy. Storage here, and guest
 * uploads (which can only be stored here), come with a Frameline plan of their own, bought from the team.
 * A studio that joined Frameline directly keeps its trial or plan as before.
 */
export async function withoutStoragePlan(db: DB, studioId: string, now = Date.now()): Promise<boolean> {
  const s = schema.studios
  const l = schema.partnerLinks
  const [row] = await db.select({
    onTrial: s.onTrial, validTill: s.validTill,
    linked: sql<number>`EXISTS (SELECT 1 FROM ${l} WHERE ${and(eq(l.provider, STUDIO_AUTOPILOT), eq(l.kind, 'studio'), eq(l.localId, studioId))})`,
  }).from(s).where(eq(s.id, studioId)).limit(1)
  return !!row?.linked && (row.onTrial || Date.parse(row.validTill) < now)
}

/**
 * Whether the rule applies to this studio. SA_DRIVE_ONLY `off` keeps everything open while studios are being told; imports
 * covered by Studio AutoPilot leave the original in Drive either way (services/drive-actions.ts).
 */
export const driveOnly = async (env: Pick<Env, 'SA_DRIVE_ONLY'>, db: DB, studioId: string): Promise<boolean> =>
  env.SA_DRIVE_ONLY !== 'off' && withoutStoragePlan(db, studioId)

/** Refuses something only a Frameline plan includes. */
export const needsStoragePlan = (what: string) =>
  new AppError(402, 'storage_plan', 'Needs a Frameline plan', `${what} Your galleries keep full-size photos in your own Google Drive. Ask us on WhatsApp for a Frameline plan with storage.`)

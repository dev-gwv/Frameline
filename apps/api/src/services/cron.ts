import { and, eq, gte, isNotNull, isNull, lte, sql } from 'drizzle-orm'
import type { Env } from '../env'
import { getDb, schema } from '../db/client'
import { purgeTrash } from '../routes/events'
import { notifyWaitingGuests } from './notify'
import { sendPartnerNotices } from './partner-notify'
import { answerPendingTickets } from './support-ai'
import { publishTopics } from './realtime'
import { purgeTrashedItems } from './trash'
import { processJob } from './add-photos'
import { checkDriveFiles } from './drive'
import { sweepStaged } from './processor'

/**
 * Every minute:
 * - Smart QR schedules that are due switch the QR to `scheduledEventId` and clear the schedule.
 * - Scheduled broadcasts that are due (not cancelled, not in the trash) are marked sent (delivery fan-out is TODO).
 * - "Notify me" requests whose gallery now has photos are sent (simulated).
 * - Gallery-changed notices for Studio AutoPilot that are due are sent (services/partner-notify.ts).
 * - Support tickets the assistant has not answered yet are answered (services/support-ai.ts).
 */
export async function runEveryMinute(env: Env, now = new Date()): Promise<{ qrs: number; broadcasts: number; notified: number }> {
  const db = getDb(env.DB)
  const at = now.toISOString()
  const q = schema.smartQrs
  const dueQrs = await db.select({ id: q.id, studioId: q.studioId }).from(q).where(and(isNotNull(q.scheduledEventId), isNotNull(q.scheduledAt), lte(q.scheduledAt, at)))
  if (dueQrs.length) {
    await db.run(sql`UPDATE smart_qrs SET event_id = scheduled_event_id, scheduled_event_id = NULL, scheduled_at = NULL
      WHERE scheduled_event_id IS NOT NULL AND scheduled_at IS NOT NULL AND scheduled_at <= ${at}`)
  }
  const b = schema.broadcasts
  const dueBroadcasts = await db.select({ id: b.id, studioId: b.studioId }).from(b).where(and(isNull(b.sentAt), isNull(b.cancelledAt), isNull(b.deletedAt), isNotNull(b.scheduledAt), lte(b.scheduledAt, at)))
  if (dueBroadcasts.length) {
    await db.run(sql`UPDATE broadcasts SET sent_at = scheduled_at WHERE sent_at IS NULL AND cancelled_at IS NULL AND deleted_at IS NULL AND scheduled_at IS NOT NULL AND scheduled_at <= ${at}`)
  }
  const studios = new Set([...dueQrs, ...dueBroadcasts].map((r) => r.studioId))
  for (const s of studios) await publishTopics(env, s, ['misc']).catch(() => undefined)
  const notified = await notifyWaitingGuests(env).catch(() => 0)
  await answerPendingTickets(env).catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'support answers failed', error: String(e) })))
  await sendPartnerNotices(env).catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'partner notices failed', error: String(e) })))
  return { qrs: dueQrs.length, broadcasts: dueBroadcasts.length, notified }
}

const failed = (stage: string, e: unknown) => console.error(JSON.stringify({ level: 'error', msg: `daily job: ${stage} failed`, error: String(e) }))

/** Photos still `processing` a day later lost their job somewhere (a queue outage): they are sent again, for a week. */
export async function requeueStuck(env: Env, now = Date.now()): Promise<number> {
  const p = schema.photos
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString()
  const rows = await getDb(env.DB).select({ id: p.id, eventId: p.eventId, studioId: p.studioId, r2Key: p.r2Key, storage: p.storage, source: p.source, quality: p.quality }).from(p)
    .where(and(eq(p.status, 'processing'), isNull(p.deletedAt), gte(p.createdAt, ago(7)), lte(p.createdAt, ago(1)))).limit(1000)
  const jobs = rows.map((r) => ({ body: processJob(r, r.quality) }))
  for (let i = 0; i < jobs.length; i += 100) await env.PHOTO_QUEUE.sendBatch(jobs.slice(i, i + 100))
  return jobs.length
}

/** Daily: permanently delete events, albums, photos, QR codes and broadcasts that have been in the trash for 30 days. */
export async function runDaily(env: Env, now = Date.now()): Promise<{ purged: number; photos: number; albums: number; qrs: number; broadcasts: number }> {
  // Each on its own: one that fails must not stop the other, today and every day after.
  const purged = await purgeTrash(env, now).catch((e) => { failed('event purge', e); return 0 })
  const items = await purgeTrashedItems(env, now).catch((e) => { failed('trash purge', e); return { photos: 0, albums: 0, qrs: 0, broadcasts: 0 } })
  await requeueStuck(env, now).catch((e) => failed('stuck photos', e))
  await sweepStaged(env, now).catch((e) => failed('imported originals', e))
  return { purged, ...items }
}

export async function handleScheduled(controller: ScheduledController, env: Env): Promise<void> {
  if (controller.cron === '0 3 * * *') {
    await runDaily(env)
    await checkDriveFiles(env).catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'drive check failed', error: String(e) })))
  }
  else await runEveryMinute(env, new Date(controller.scheduledTime))
}

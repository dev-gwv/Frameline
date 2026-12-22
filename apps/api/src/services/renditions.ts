import { eq } from 'drizzle-orm'
import type { Env } from '../env'
import { getDb, schema } from '../db/client'
import { webCopyKey } from '../db/mappers'

type EventRow = typeof schema.events.$inferSelect
type PhotoRow = typeof schema.photos.$inferSelect

/** What the processor burns in: the gallery's watermark rule, with logo mode resolved to the studio's name. */
export interface WatermarkSpec {
  text: string
  subtitle?: string
  position: 'tl' | 'tc' | 'tr' | 'bl' | 'bc' | 'br'
  size: 'subtle' | 'normal' | 'bold'
  opacity: number
  edgeOffset?: number
}

/**
 * The watermark a guest's download of this size must carry, or null for none. Mirrors the gallery
 * (DownloadSheet's applyWatermark + fallbackWatermark): on unless the event turns it off; a studio with no
 * saved watermark gets its name, bottom right.
 */
export async function watermarkFor(env: Env, e: EventRow, size: '2048' | '3072'): Promise<WatermarkSpec | null> {
  if (e.settings.watermarkOff) return null
  const db = getDb(env.DB)
  const [wm] = await db.select({ s: schema.watermarks.settings }).from(schema.watermarks).where(eq(schema.watermarks.studioId, e.studioId)).limit(1)
  const [st] = await db.select({ name: schema.studios.name }).from(schema.studios).where(eq(schema.studios.id, e.studioId)).limit(1)
  const name = st?.name ?? 'Studio'
  if (!wm) return { text: name, position: 'br', size: 'normal', opacity: 70, edgeOffset: 3 }
  const s = wm.s
  if (!(size === '3072' ? s.applyTo.originals : s.applyTo.downloads)) return null
  return {
    text: s.mode === 'logo' ? name : s.text || name, subtitle: s.subtitle || undefined,
    position: s.position, size: s.size, opacity: s.opacity, edgeOffset: s.edgeOffset,
  }
}

/**
 * A download-size file for one photo, or null when there is none to give (the gallery then renders it itself).
 *   - Plain and unrotated: the rendition the processor wrote at upload (…/renditions/<size>.jpg).
 *   - Watermarked or turned by the studio: rendered now by the processor, so it is always current.
 *   - No processor: null.
 */
export async function downloadFile(env: Env, p: PhotoRow, size: '2048' | '3072', watermark: WatermarkSpec | null, opts: { wait?: boolean } = {}): Promise<ReadableStream<Uint8Array> | null> {
  if (!p.r2Key || !env.PROCESSOR_URL) return null
  if (!watermark && !p.rotation) {
    const stored = await env.MEDIA.get(p.r2Key.replace(/\/[^/]+$/, `/renditions/${size}.jpg`))
    if (stored) return stored.body
  }
  // An original in Drive isn't in R2 for the processor: it renders from the web copy (2048 px at most).
  const source = p.storage === 'drive' ? webCopyKey(p.r2Key) : p.r2Key
  // Busy (an upload is being processed) is over in seconds: a ZIP waits for it rather than leave the photo out.
  for (const pause of opts.wait ? [2, 5, 10, 20, 0] : [0]) {
    const res = await renderNow(env, p, source, size, watermark)
    if (res?.ok && res.body) return res.body
    await res?.body?.cancel().catch(() => undefined)
    if (!pause || (res && res.status !== 503)) return null
    await new Promise((r) => setTimeout(r, pause * 1000))
  }
  return null
}

const RENDER_TIMEOUT_MS = 60_000

async function renderNow(env: Env, p: PhotoRow, source: string, size: '2048' | '3072', watermark: WatermarkSpec | null): Promise<Response | null> {
  return fetch(`${env.PROCESSOR_URL!.replace(/\/$/, '')}/render`, {
    method: 'POST', signal: AbortSignal.timeout(RENDER_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', ...(env.PROCESSOR_TOKEN ? { Authorization: `Bearer ${env.PROCESSOR_TOKEN}` } : {}) },
    body: JSON.stringify({ bucket: env.R2_BUCKET_NAME, key: source, size: Number(size), rotation: p.rotation || undefined, watermark: watermark ?? undefined }),
  }).catch(() => null)
}

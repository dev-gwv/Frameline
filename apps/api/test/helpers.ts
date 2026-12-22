import { SELF, env } from 'cloudflare:test'
import { expect } from 'vitest'
import { eq } from 'drizzle-orm'
import { getDb, schema } from '../src/db/client'
import { signAccessToken } from '../src/services/sessions'

export const BASE = 'https://api.test'

let ipCounter = Math.floor(Math.random() * 200)
/** A fresh client IP so per-IP rate limits don't leak between tests. */
export const freshIp = () => `10.${Math.floor(Math.random() * 250)}.${(ipCounter++ % 250) + 1}.${Math.floor(Math.random() * 250) + 1}`

export interface CallOpts { token?: string; body?: unknown; headers?: Record<string, string>; ip?: string; method?: string }

export async function call(path: string, opts: CallOpts = {}) {
  const headers: Record<string, string> = { 'cf-connecting-ip': opts.ip ?? freshIp(), ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await SELF.fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })
  const text = await res.text()
  let json: any = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { res, status: res.status, json, headers: res.headers }
}

export const SEED = {
  owner: { id: 'u1', email: 'aarav@northlight.in', name: 'Aarav Mehta' },
  editor: { id: 'u2', email: 'meera@northlight.in', name: 'Meera Iyer' },
  uploader: { id: 'u3', email: 'kunal.shah@gmail.com', name: 'Kunal Shah' },
} as const

/** Mints an access token for a seeded user directly (auth flows themselves are covered in auth.test.ts). */
export function tokenFor(who: keyof typeof SEED) {
  return signAccessToken(env.JWT_SECRET, SEED[who], `fam_test_${who}`)
}

export function expectProblem(r: { status: number; json: any; headers: Headers }, status: number, code?: string) {
  expect(r.status).toBe(status)
  expect(r.headers.get('content-type')).toContain('application/problem+json')
  expect(r.json).toMatchObject({ status, type: expect.stringContaining('/problems/'), title: expect.any(String), detail: expect.any(String), requestId: expect.any(String) })
  if (code) expect(r.json.code).toBe(code)
  expect(r.json.stack).toBeUndefined()
}

/** Puts a ready photo with a real file and web copy straight into an event's first album. */
export async function addPhoto(eventId: string, over: Partial<typeof schema.photos.$inferInsert> = {}) {
  const db = getDb(env.DB)
  const [ev] = await db.select().from(schema.events).where(eq(schema.events.id, eventId)).limit(1)
  const albums = await db.select().from(schema.albums).where(eq(schema.albums.eventId, eventId))
  let album = albums.find((a) => a.kind === 'album' && !a.deletedAt)
  if (!album) {
    album = { ...albums[0]!, id: `al_t${crypto.randomUUID().slice(0, 12)}`, name: 'Photos', kind: 'album', order: 1, photoCount: 0 }
    await db.insert(schema.albums).values(album).run()
  }
  const [like] = await db.select().from(schema.photos).limit(1)
  const id = `ph_t${crypto.randomUUID().slice(0, 12)}`
  const r2Key = `studios/${ev!.studioId}/events/${eventId}/originals/${id}/a.jpg`
  const row = {
    ...like!, id, eventId, studioId: ev!.studioId, albumId: album.id, filename: 'A.JPG', status: 'ready' as const, hidden: false, deletedAt: null, reviewStatus: null,
    r2Key, url: null, webCopy: true, storage: 'r2' as const, driveFileId: null, copiedFrom: null, enhancedFrom: null, covered: false, createdAt: new Date().toISOString(), ...over,
  }
  await db.insert(schema.photos).values(row).run()
  if (row.r2Key === r2Key) for (const k of [r2Key, r2Key.replace('a.jpg', 'renditions/2048.jpg'), r2Key.replace('a.jpg', 'renditions/3072.jpg')]) await env.MEDIA.put(k, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { httpMetadata: { contentType: 'image/jpeg' } })
  return row
}

export const uniqueEmail = (tag: string) => `${tag}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.com`

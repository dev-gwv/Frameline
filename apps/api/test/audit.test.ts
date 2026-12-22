import { env } from 'cloudflare:test'
import { and, eq, inArray } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { getDb, schema } from '../src/db/client'
import { attachment, ipNet } from '../src/lib/http'
import { signJwt } from '../src/lib/jwt'
import { purgeEvent } from '../src/routes/events'
import { requeueStuck } from '../src/services/cron'
import { hardDeletePhotos } from '../src/services/trash'
import { addPhoto, BASE, call, expectProblem, freshIp, tokenFor, uniqueEmail } from './helpers'

/** The December 2026 audit: each of these was a hole or a bug, and stays closed. */

const RIYA = '6402F9F'
const TESSERA = '3F9E21D'
const db = () => getDb(env.DB)
const p = schema.photos
const e = schema.events
const row = async (id: string) => (await db().select().from(p).where(eq(p.id, id)).limit(1))[0]
const event = async (id: string) => (await db().select().from(e).where(eq(e.id, id)).limit(1))[0]!

describe('who counts as one caller', () => {
  it('counts a whole IPv6 home network as one, or every request comes from a new address', () => {
    expect(ipNet('2401:4900:1c2a:77f1:aaaa:bbbb:cccc:dddd')).toBe(ipNet('2401:4900:1c2a:77f1::1'))
    expect(ipNet('2401:4900:1c2a:77f1::1')).not.toBe(ipNet('2401:4900:1c2a:77f2::1'))
    expect(ipNet('10.1.2.3')).toBe('10.1.2.3')
  })

  it('locks a phone, not its Wi-Fi; made-up phones still run into the network’s limit', async () => {
    const ip = freshIp()
    const guess = (device: string, pin = '0000') => call('/v1/public/events/7A1C0B2/pin', { body: { pin }, ip, headers: { 'x-guest-device': device } })
    for (let i = 0; i < 5; i++) await guess('phone-one-aaaa')
    expectProblem(await guess('phone-one-aaaa'), 429, 'pin_locked')
    expectProblem(await guess('phone-two-bbbb'), 401, 'invalid_pin')
    const more = await Promise.all(Array.from({ length: 45 }, (_, i) => guess(`made-up-${1000 + i}`)))
    expect(more.filter((r) => r.status === 429).length).toBeGreaterThan(0)
    expectProblem(await guess('phone-three-ccc'), 429, 'pin_locked')
  })
})

describe('file names', () => {
  it('can’t break out of the download header, and keeps other scripts', () => {
    const h = attachment('a"; filename="evil.html\r\nX: 1 शादी.jpg')
    expect(h).not.toMatch(/[\r\n]/)
    expect(h.match(/"/g)).toHaveLength(2)
    expect(h).toContain("filename*=UTF-8''")
    expect(() => new Headers({ 'Content-Disposition': h })).not.toThrow()
  })
})

describe('guest sessions', () => {
  it('an old session keeps who the guest is, but opens nothing', async () => {
    const pin = await call(`/v1/public/events/${RIYA}/pin`, { body: { pin: '5211' } })
    const reg = await call(`/v1/public/events/${RIYA}/register`, { token: pin.json.token, body: { name: 'Back Again', phone: '9000000077' } })
    const guestId = reg.json.guestId as string
    const ev = await event('ev_riya')
    const old = await signJwt(env.JWT_SECRET, { sub: ev.id, gid: guestId, sid: ev.studioId, all: true, aud: 'guest' }, -3600)
    expectProblem(await call(`/v1/public/events/${RIYA}/photos`, { token: old }), 401, 'guest_token_expired')
    expectProblem(await call(`/v1/public/events/${RIYA}/register`, { token: old, body: { name: 'X', phone: '9000000077' } }), 401, 'pin_required')
    // The PIN again: the same guest as yesterday, and not "all photos" because the old session once had it.
    const again = await call(`/v1/public/events/${RIYA}/pin`, { token: old, body: { pin: '5211' } })
    expect(again.json).toMatchObject({ guestId, seeAll: false })
    // Signed with another key it is nobody.
    const forged = await signJwt('x'.repeat(40), { sub: ev.id, gid: guestId, sid: ev.studioId, all: true, aud: 'guest' }, -3600)
    expect((await call(`/v1/public/events/${RIYA}/photos`, { token: forged })).status).toBe(401)
  })

  it('a ZIP link stops when the gallery stops giving downloads', async () => {
    const ev = await event('ev_tessera')
    const id = `zip_${crypto.randomUUID()}`
    await db().insert(schema.zipRequests).values({ id, studioId: ev.studioId, eventId: ev.id, email: 'a@example.com', photoCount: 1, status: 'ready', requestedAt: new Date().toISOString(), readyAt: new Date().toISOString(), requestedBy: 'guest' }).run()
    const get = () => call(`/v1/public/zips/${id}`)
    const open = (await get()).status
    await db().update(e).set({ settings: { ...ev.settings, downloads: 'none' } }).where(eq(e.id, ev.id)).run()
    try { expect((await get()).status).toBe(404) } finally { await db().update(e).set({ settings: ev.settings }).where(eq(e.id, ev.id)).run() }
    expect(open).not.toBe(404)
  })

  it('limits the forms anyone can send', async () => {
    const ip = freshIp()
    const tries = []
    for (let i = 0; i < 22; i++) tries.push(await call(`/v1/public/events/${TESSERA}/enquiries`, { ip, body: { name: 'Spam', phone: '9000000002', message: 'hi' } }))
    expect(tries.at(-1)!.status).toBe(429)
  })
})

describe('photos', () => {
  it('hiding a photo hides its copies in other albums, and showing it brings them back', async () => {
    const a = await addPhoto('ev_tessera')
    const copy = await addPhoto('ev_tessera', { copiedFrom: a.id, r2Key: a.r2Key })
    const token = await tokenFor('editor')
    for (const hidden of [true, false]) {
      expect((await call('/v1/photos', { method: 'PATCH', token, body: { ids: [a.id], patch: { hidden } } })).status).toBeLessThan(300)
      expect((await row(copy.id))!.hidden).toBe(hidden)
    }
    expectProblem(await call('/v1/photos', { method: 'PATCH', token, body: { ids: [a.id], patch: { albumId: '' } } }), 422)
  })

  it('deleting for good leaves no file behind, unless a copy still uses it', async () => {
    const a = await addPhoto('ev_tessera')
    const copy = await addPhoto('ev_tessera', { copiedFrom: a.id, r2Key: a.r2Key })
    const files = async () => (await env.MEDIA.list({ prefix: a.r2Key!.replace('a.jpg', '') })).objects.length
    await hardDeletePhotos(env, eq(p.id, a.id))
    expect(await files()).toBe(3)
    await hardDeletePhotos(env, eq(p.id, copy.id))
    expect(await files()).toBe(0)
  })

  it('a part of a file says which part it is', async () => {
    const a = await addPhoto('ev_tessera')
    const list = await call(`/v1/photos/${a.id}`, { token: await tokenFor('editor') })
    const url = String(list.json.url ?? list.json.webUrl)
    const part = await call(url.slice(url.indexOf('/v1/')), { headers: { range: 'bytes=1-2' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 1-2/4')
  })

  it('sends photos stuck in processing round again', async () => {
    const at = new Date(Date.now() - 2 * 86_400_000).toISOString()
    const a = await addPhoto('ev_tessera', { status: 'processing', createdAt: at })
    const sent: string[] = []
    const queue = { sendBatch: async (jobs: { body: { photoId: string } }[]) => { sent.push(...jobs.map((j) => j.body.photoId)) } }
    await requeueStuck({ ...env, PHOTO_QUEUE: queue } as never)
    expect(sent).toContain(a.id)
    await db().delete(p).where(eq(p.id, a.id)).run()
  })
})

describe('the team', () => {
  it('uploaders see their own questions only, no billing and no wallet', async () => {
    const [owner, uploader] = [await tokenFor('owner'), await tokenFor('uploader')]
    const asked = await call('/v1/tickets', { token: owner, body: { subject: 'Private to the owner', platform: 'admin', body: 'About our bill' } })
    expect(asked.status).toBe(201)
    const seen = await call('/v1/tickets', { token: uploader })
    expect(seen.json.items.map((t: { id: string }) => t.id)).not.toContain(asked.json.id)
    expectProblem(await call(`/v1/tickets/${asked.json.id}/messages`, { token: uploader, body: { body: 'hi' } }), 404)
    expect((await call('/v1/studio', { token: uploader })).json.billing).toBeUndefined()
    expect((await call('/v1/studio/usage', { token: uploader })).json.walletCredits).toBe(0)
    expectProblem(await call('/v1/studio/credits/spend', { token: await tokenFor('editor'), body: { amount: 1, description: 'x' } }), 403)
  })

  it('takes an uploader with more than 90 events', async () => {
    const [m] = await db().select().from(schema.memberships).where(eq(schema.memberships.userId, 'u3')).limit(1)
    await db().update(schema.memberships).set({ eventIds: [...m!.eventIds, ...Array.from({ length: 150 }, (_, i) => `ev_gone_${i}`)] }).where(eq(schema.memberships.id, m!.id)).run()
    try {
      expect((await call('/v1/events', { token: await tokenFor('uploader') })).status).toBe(200)
      expect((await call('/v1/team', { token: await tokenFor('owner') })).status).toBe(200)
    } finally { await db().update(schema.memberships).set({ eventIds: m!.eventIds }).where(eq(schema.memberships.id, m!.id)).run() }
  })
})

describe('events', () => {
  it('two settings saved at once both stay', async () => {
    const token = await tokenFor('owner')
    const before = await event('ev_tessera')
    await Promise.all([
      call('/v1/events/ev_tessera/settings', { method: 'PATCH', token, body: { requireRegistration: !before.settings.requireRegistration } }),
      call('/v1/events/ev_tessera/pin/reset', { method: 'POST', token }),
      call('/v1/events/ev_tessera/settings', { method: 'PATCH', token, body: { watermarkOff: !before.settings.watermarkOff } }),
    ])
    const s = (await event('ev_tessera')).settings
    expect(s.requireRegistration).toBe(!before.settings.requireRegistration)
    expect(!!s.watermarkOff).toBe(!before.settings.watermarkOff)
    expect(s.pin).not.toBe(before.settings.pin)
    await db().update(e).set({ settings: before.settings }).where(eq(e.id, 'ev_tessera')).run()
  })

  it('deleting an event for good keeps a printed QR that was due to move to another', async () => {
    const token = await tokenFor('owner')
    const make = async (name: string) => (await call('/v1/events', { token, body: { name, date: '2026-12-20', city: 'Pune', type: 'wedding', preset: 'private-family' } })).json.id as string
    const [a, b] = [await make('Old'), await make('Next')]
    const qr = (await call('/v1/qrs', { token, body: { name: 'Printed', eventId: a } })).json.id as string
    await db().update(schema.smartQrs).set({ scheduledEventId: b, scheduledAt: '2099-01-01T00:00:00.000Z' }).where(eq(schema.smartQrs.id, qr)).run()
    await purgeEvent(env, 'st_northlight', a)
    expect((await db().select().from(schema.smartQrs).where(eq(schema.smartQrs.id, qr)))[0]).toMatchObject({ eventId: b, scheduledEventId: null })
  })

  it('refuses a host email that isn’t one', async () => {
    const r = await call('/v1/events/ev_tessera', { method: 'PATCH', token: await tokenFor('owner'), body: { hosts: [{ id: 'h1', name: 'X', email: 'a@b.in>\r\nRCPT TO:<c@d.in', access: 'full', status: 'invited' }] } })
    expectProblem(r, 422)
  })
})

describe('with AI off', () => {
  it('a gallery set to "own photos only" still lets guests save photos', async () => {
    const off = { ...env, AI_FEATURES: 'off' }
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined }
    const go = async (path: string, init: RequestInit = {}, token?: string) => (await worker.fetch(new Request(`${BASE}${path}`, {
      ...init, headers: { 'content-type': 'application/json', 'cf-connecting-ip': freshIp(), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    }) as never, off as never, ctx as never)) as unknown as Response
    const a = await addPhoto('ev_riya')
    const s = (await (await go(`/v1/public/events/${RIYA}/pin`, { method: 'POST', body: JSON.stringify({ pin: '5211' }) })).json()) as { token: string }
    const r = await go(`/v1/public/photos/${a.id}/download`, {}, s.token)
    // Tests run without a processor, so there is no file to hand over: allowed, not "you may not" (403).
    expect(((await r.json()) as { code: string }).code).toBe('rendition_unavailable')
    await db().delete(p).where(and(eq(p.eventId, 'ev_riya'), inArray(p.id, [a.id]))).run()
  })
})

describe('mail', () => {
  it('stops one address being sent ZIP after ZIP', async () => {
    const ev = await event('ev_tessera')
    await addPhoto(ev.id)
    await db().update(e).set({ settings: { ...ev.settings, watermarkOff: true, downloads: 'all' } }).where(eq(e.id, ev.id)).run()
    const email = uniqueEmail('zip')
    const got = []
    for (let i = 0; i < 7; i++) got.push((await call(`/v1/public/events/${TESSERA}/zips`, { body: { email } })).status)
    await db().update(e).set({ settings: ev.settings }).where(eq(e.id, ev.id)).run()
    expect(got.slice(0, 6)).toEqual(Array(6).fill(202))
    expect(got[6]).toBe(429)
  })
})

describe('guest photo list', () => {
  it('returns chosen photos by id, only ones guests may see, and never another event’s', async () => {
    const [shown, hidden, other] = [await addPhoto('ev_tessera'), await addPhoto('ev_tessera', { hidden: true }), await addPhoto('ev_riya')]
    const r = await call(`/v1/public/events/${TESSERA}/photos?ids=${[shown.id, hidden.id, other.id].join(',')}`)
    expect(r.status).toBe(200)
    expect(r.json.items.map((x: { id: string }) => x.id)).toEqual([shown.id])
    await db().delete(p).where(inArray(p.id, [shown.id, hidden.id, other.id])).run()
  })
})

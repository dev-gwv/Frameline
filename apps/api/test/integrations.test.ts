import { SELF, env } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import { matchFaces } from '../src/services/faces'
import { seal } from '../src/lib/seal'
import { addPhoto, BASE, call, expectProblem, freshIp, SEED } from './helpers'

/**
 * Studio AutoPilot opening Frameline as its gallery add-on: sign-in from a single-use token, and one gallery
 * per project. Tokens are minted here the way Studio AutoPilot's server mints them.
 */

const SECRET = env.STUDIOAUTOPILOT_SECRET!
const enc = new TextEncoder()
const b64 = (bytes: Uint8Array | ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const uid = () => crypto.randomUUID()

async function mint(over: Record<string, unknown> = {}, secret = SECRET): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    iss: 'studioautopilot', aud: 'frameline', sub: uid(), jti: uid(), iat: now, exp: now + 60, purpose: 'sso',
    cid: uid(), cname: 'Sharma Studio', name: 'Ravi Sharma', email: `ravi.${uid().slice(0, 8)}@example.com`,
    email_verified: true, role: 'owner', ...over,
  }
  const head = b64(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })))
  const body = b64(enc.encode(JSON.stringify(claims)))
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = b64(await crypto.subtle.sign('HMAC', key, enc.encode(`${head}.${body}`)))
  return `${head}.${body}.${sig}`
}

/** The redirect itself, not where it leads: the admin app is not this worker. */
async function sso(token: string) {
  const res = await SELF.fetch(`${BASE}/v1/integrations/studioautopilot/sso?token=${encodeURIComponent(token)}`, {
    redirect: 'manual', headers: { 'cf-connecting-ip': freshIp() },
  })
  await res.text()
  return { status: res.status, headers: res.headers }
}

/** Follows the redirect's fragment the way the admin app's /auth/callback does. */
function sessionFrom(location: string | null) {
  expect(location).toBeTruthy()
  const url = new URL(location!)
  const frag = new URLSearchParams(url.hash.slice(1))
  return { url, accessToken: frag.get('access_token')! }
}

describe('signing in from Studio AutoPilot', () => {
  it('makes the owner\'s studio and lands them where they were going', async () => {
    const cid = uid()
    const r = await sso(await mint({ cid, cname: 'Kapoor Films', to: '/events?new=1' }))
    expect(r.status).toBe(302)
    const { url, accessToken } = sessionFrom(r.headers.get('location'))
    expect(`${url.origin}${url.pathname}`).toBe(`${env.APP_URL}/auth/callback`)
    expect(url.searchParams.get('from')).toBe('/events?new=1')
    expect(r.headers.get('cache-control')).toContain('no-store')

    const me = await call('/v1/me', { token: accessToken })
    expect(me.status).toBe(200)
    expect(me.json.memberships).toEqual([expect.objectContaining({ role: 'owner', studioName: 'Kapoor Films' })])
  })

  it('opens a link only once', async () => {
    const token = await mint()
    expect((await sso(token)).status).toBe(302)
    const again = await sso(token)
    expect(again.headers.get('location')).toBe(`${env.APP_URL}/login?error=sa_link_expired`)
  })

  it('refuses a forged, expired, long-lived or wrong-purpose token', async () => {
    const now = Math.floor(Date.now() / 1000)
    for (const token of [
      await mint({}, 'not-the-shared-secret-not-the-shared-secret'),
      await mint({ iat: now - 600, exp: now - 300 }),
      await mint({ exp: now + 3600 }),
      await mint({ purpose: 'api' }),
      await mint({ iss: 'someone-else' }),
      'not.a.token',
    ]) {
      expect((await sso(token)).headers.get('location')).toBe(`${env.APP_URL}/login?error=sa_link_expired`)
    }
  })

  it('never sends someone outside the admin app', async () => {
    const r = await sso(await mint({ to: '//evil.example/steal' }))
    expect(sessionFrom(r.headers.get('location')).url.searchParams.get('from')).toBe('/events')
  })

  it('lets the team in only after the owner, and as editors', async () => {
    const cid = uid()
    const early = await sso(await mint({ cid, role: 'editor' }))
    expect(early.headers.get('location')).toBe(`${env.APP_URL}/login?error=sa_studio_not_set_up`)

    await sso(await mint({ cid, role: 'owner', cname: 'Mehta Studio' }))
    const later = await sso(await mint({ cid, role: 'editor' }))
    const me = await call('/v1/me', { token: sessionFrom(later.headers.get('location')).accessToken })
    expect(me.json.memberships).toEqual([expect.objectContaining({ role: 'editor', studioName: 'Mehta Studio' })])
  })

  it('is the same person every time, matched by their Studio AutoPilot id', async () => {
    const sub = uid()
    const cid = uid()
    const first = await call('/v1/me', { token: sessionFrom((await sso(await mint({ sub, cid }))).headers.get('location')).accessToken })
    const second = await call('/v1/me', { token: sessionFrom((await sso(await mint({ sub, cid, email: 'changed@example.com' }))).headers.get('location')).accessToken })
    expect(second.json.user.id).toBe(first.json.user.id)
    expect(second.json.memberships).toHaveLength(1)
  })

  it('does not hand over an account for an email Studio AutoPilot has not confirmed', async () => {
    // Its team logins may carry any email. Typing the Frameline owner's address must not open their account.
    const r = await sso(await mint({ email: SEED.owner.email, email_verified: false }))
    const me = await call('/v1/me', { token: sessionFrom(r.headers.get('location')).accessToken })
    expect(me.json.user.id).not.toBe(SEED.owner.id)
    expect(me.json.user.email).toMatch(/@users\.studioautopilot\.invalid$/)
    expect(me.json.memberships.map((m: { studioId: string }) => m.studioId)).not.toContain('st_northlight')
  })

  it('keeps a confirmed owner\'s own studio rather than making them a second one', async () => {
    const r = await sso(await mint({ email: SEED.owner.email, email_verified: true, role: 'owner' }))
    const me = await call('/v1/me', { token: sessionFrom(r.headers.get('location')).accessToken })
    expect(me.json.user.id).toBe(SEED.owner.id)
    expect(me.json.memberships).toHaveLength(1)
    expect(me.json.memberships[0]).toMatchObject({ studioId: 'st_northlight', role: 'owner' })
  })
})

describe('a project\'s gallery', () => {
  const api = (path: string, token: string, body?: unknown) => call(`/v1/integrations/studioautopilot${path}`, { token, body })
  const project = { projectId: 'proj-1', name: 'Priya & Rahul\'s Wedding', date: '2026-12-11T00:00:00.000Z', city: 'Jaipur' }

  it('is made once per project, and read back', async () => {
    const cid = uid()
    const sub = uid()
    const made = await api('/events', await mint({ cid, sub, purpose: 'api' }), project)
    expect(made.status).toBe(201)
    expect(made.json).toMatchObject({ projectId: 'proj-1', name: project.name, status: 'draft', photoCount: 0, adminPath: `/events/${made.json.eventId}` })
    expect(made.json.galleryUrl).toBe(`${env.GALLERY_URL}/${made.json.shortId}`)
    expect(made.json.pin).toMatch(/^\d{4}$/)

    const again = await api('/events', await mint({ cid, sub, purpose: 'api' }), project)
    expect(again.status).toBe(200)
    expect(again.json.eventId).toBe(made.json.eventId)

    const read = await api('/events/proj-1', await mint({ cid, sub, purpose: 'api' }))
    expect(read.status).toBe(200)
    expect(read.json.eventId).toBe(made.json.eventId)
  })

  it('makes a gallery guests can use today: PIN and registration on, downloads on, no selfie needed', async () => {
    const made = await api('/events', await mint({ purpose: 'api' }), project)
    const row = await env.DB.prepare('SELECT settings FROM events WHERE id = ?').bind(made.json.eventId).first<{ settings: string }>()
    const s = JSON.parse(row!.settings)
    expect(s).toMatchObject({ access: 'link-pin', requireRegistration: true, facePrivacy: false, downloads: 'all' })

    // Not ready while empty; with a photo, the PIN opens it and a ZIP of everything can be asked for.
    const r = (path: string, body?: unknown, token?: string) => call(`/v1/public/events/${made.json.shortId}${path}`, { body, ...(token ? { token } : {}) })
    expectProblem(await r('/pin', { pin: made.json.pin }), 403, 'gallery_empty')
    await env.DB.prepare('UPDATE events SET photo_count = 1 WHERE id = ?').bind(made.json.eventId).run()
    const session = await r('/pin', { pin: made.json.pin })
    expect(session.status).toBe(200)
    const guestToken = session.json.token ?? session.json.accessToken
    // A ZIP can't carry the studio watermark: watermarked galleries save photos one by one in the gallery.
    expectProblem(await r('/zips', { email: 'guest@example.com' }, guestToken), 409, 'watermark_required')
    await env.DB.prepare(`UPDATE events SET settings = json_set(settings, '$.watermarkOff', json('true')) WHERE id = ?`).bind(made.json.eventId).run()
    // The event says it has a photo but no photo is there: nothing to email.
    expectProblem(await r('/zips', { email: 'guest@example.com' }, guestToken), 409, 'zip_empty')
    await addPhoto(made.json.eventId)
    const zip = await r('/zips', { email: 'guest@example.com' }, guestToken)
    expect(zip.status).toBe(202)
  })

  it('keeps two companies\' projects apart even with the same project id', async () => {
    const a = await api('/events', await mint({ purpose: 'api' }), project)
    const b = await api('/events', await mint({ purpose: 'api' }), project)
    expect(a.json.eventId).not.toBe(b.json.eventId)
  })

  it('makes a new gallery when the old one was moved to the trash', async () => {
    const cid = uid()
    const first = await api('/events', await mint({ cid, purpose: 'api' }), project)
    await env.DB.prepare('UPDATE events SET deleted_at = ? WHERE id = ?').bind(new Date().toISOString(), first.json.eventId).run()
    expectProblem(await api('/events/proj-1', await mint({ cid, purpose: 'api' })), 404)
    const second = await api('/events', await mint({ cid, purpose: 'api' }), project)
    expect(second.status).toBe(201)
    expect(second.json.eventId).not.toBe(first.json.eventId)
  })

  it('waits for the owner, like sign-in', async () => {
    expectProblem(await api('/events', await mint({ role: 'editor', purpose: 'api' }), project), 409, 'partner_studio_not_set_up')
  })

  it('takes only server tokens, and each only once', async () => {
    expectProblem(await api('/events', await mint({ purpose: 'sso' }), project), 401, 'invalid_partner_token')
    const token = await mint({ purpose: 'api' })
    expect((await api('/events', token, project)).status).toBe(201)
    expectProblem(await api('/events', token, project), 401, 'partner_token_used')
    expectProblem(await call('/v1/integrations/studioautopilot/events', { body: project }), 401, 'missing_token')
  })
})

describe('selfie search', () => {
  it('never returns a photo a guest may not see, even when no person is matched', async () => {
    // Every vector hit has no person until face clustering exists, and those hits used to skip the
    // visibility rules: a hidden photo came back to a guest through a selfie.
    const rows = await env.DB.prepare(
      `SELECT p.id, p.event_id FROM photos p JOIN albums a ON a.id = p.album_id
        WHERE p.status = 'ready' AND p.hidden = 0 AND p.deleted_at IS NULL AND a.kind = 'album'
          AND (p.review_status IS NULL OR p.review_status = 'approved') ORDER BY p.id LIMIT 2`,
    ).all<{ id: string; event_id: string }>()
    const [shown, hidden] = rows.results
    expect(hidden?.event_id).toBe(shown!.event_id)
    await env.DB.prepare('UPDATE photos SET hidden = 1 WHERE id = ?').bind(hidden!.id).run()
    for (const [v, p] of [['vtest-1', shown!.id], ['vtest-2', hidden!.id]] as const) {
      await env.DB.prepare('INSERT INTO faces (id, photo_id, event_id, person_id, box, vector_id) VALUES (?, ?, ?, NULL, ?, ?)')
        .bind(`f_${v}`, p, shown!.event_id, '[0,0,1,1]', v).run()
    }
    const index = { query: async () => ({ count: 2, matches: [{ id: 'vtest-1', score: 0.9 }, { id: 'vtest-2', score: 0.9 }] }) }
    const prod = { ...env, ENVIRONMENT: 'production' as const, VECTORIZE_REMOTE: undefined, FACES: index as unknown as VectorizeIndex }
    const r = await matchFaces(prod, shown!.event_id, 'selfie', new Array(128).fill(0.1))
    expect(r.personId).toBeNull()
    expect(r.photoIds).toEqual([shown!.id])
  })
})

describe('what Studio AutoPilot reads back', () => {
  const api = (path: string, token: string, body?: unknown) => call(`/v1/integrations/studioautopilot${path}`, { token, body })

  it('lists the company\'s galleries and its studio, with the PINs and figures the project page shows', async () => {
    const cid = uid()
    const sub = uid()
    const before = await api('/studio', await mint({ cid, sub, purpose: 'api' }))
    expect(before.json).toMatchObject({ linked: false, galleries: 0 })
    expect((await api('/events', await mint({ cid, sub, purpose: 'api' }))).json.items).toEqual([])

    const made = await api('/events', await mint({ cid, sub, purpose: 'api' }), { projectId: 'p-a', name: 'Anaya & Dev', date: '2026-12-01T00:00:00.000Z' })
    await api('/events', await mint({ cid, sub, purpose: 'api' }), { projectId: 'p-b', name: 'Mehra Reception', date: '2026-12-02T00:00:00.000Z' })
    await api('/events', await mint({ purpose: 'api' }), { projectId: 'p-other', name: 'Someone else', date: '2026-12-03T00:00:00.000Z' })

    const list = await api('/events', await mint({ cid, sub, purpose: 'api' }))
    expect(list.status).toBe(200)
    expect(list.json.items.map((g: { projectId: string }) => g.projectId).sort()).toEqual(['p-a', 'p-b'])
    expect(list.json.items[0]).toMatchObject({ facePrivacy: false, fullAccessPin: null, visits: 0 })
    expect(list.json.items[0].expiresAt).toBeTruthy()

    const one = await api('/events/p-a', await mint({ cid, sub, purpose: 'api' }))
    expect(one.json).toMatchObject({ eventId: made.json.eventId, guests: 0, pin: made.json.pin })

    const studio = await api('/studio', await mint({ cid, sub, purpose: 'api' }))
    expect(studio.json).toMatchObject({ linked: true, studioName: 'Sharma Studio', galleries: 2, adminUrl: env.APP_URL })
    expect(typeof studio.json.walletRupees).toBe('number')
  })
})

describe('Google Drive through Studio AutoPilot', () => {
  const api = (path: string, token: string, body?: unknown) => call(`/v1/integrations/studioautopilot${path}`, { token, body })
  const bag = env as unknown as Record<string, unknown>
  const KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DRIVE_TOKEN_KEY', 'GOOGLE_PICKER_API_KEY'] as const
  const saved: Record<string, unknown> = {}
  const on = () => { for (const k of KEYS) saved[k] = bag[k]; Object.assign(bag, { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs', DRIVE_TOKEN_KEY: 'k'.repeat(44), GOOGLE_PICKER_API_KEY: 'pk' }) }
  const off = () => { for (const k of KEYS) bag[k] = saved[k] }

  it('says whether the studio connected Drive, keeps originals there when asked, and gives the admin paths', async () => {
    on()
    try {
      const cid = uid()
      const sub = uid()
      const first = await api('/events', await mint({ cid, sub, purpose: 'api' }), { projectId: 'd-1', name: 'Drive wedding', date: '2026-12-01T00:00:00.000Z' })
      expect(first.json).toMatchObject({ photosFrom: 'drive', originalsIn: 'drive', importPath: `/events/${first.json.eventId}?modal=import` })
      const notYet = await api('/studio', await mint({ cid, sub, purpose: 'api' }))
      expect(notYet.json.drive).toMatchObject({ available: true, importAvailable: true, connected: false, needsReconnect: false, settingsPath: '/settings/drive' })
      // While studios may still store here: asking for Drive before it is connected is refused, and a gallery nobody chose for is undecided.
      bag.SA_DRIVE_ONLY = 'off'
      try {
        expectProblem(await api('/events', await mint({ cid, sub, purpose: 'api' }), { projectId: 'd-2', name: 'Too early', date: '2026-12-02T00:00:00.000Z', originalsIn: 'drive' }), 409, 'drive_not_connected')
        expect((await api('/events', await mint({ cid, sub, purpose: 'api' }), { projectId: 'd-4', name: 'Undecided', date: '2026-12-02T00:00:00.000Z' })).json).toMatchObject({ photosFrom: null, originalsIn: 'frameline' })
        expect((await api('/events', await mint({ cid, sub, purpose: 'api' }), { projectId: 'd-5', name: 'Uploads', date: '2026-12-02T00:00:00.000Z', photosFrom: 'computer' })).json.photosFrom).toBe('computer')
      } finally { delete bag.SA_DRIVE_ONLY }

      const ev = await env.DB.prepare('SELECT studio_id FROM events WHERE id = ?').bind(first.json.eventId).first<{ studio_id: string }>()
      const now = new Date().toISOString()
      await env.DB.prepare(`INSERT INTO drive_connections (studio_id, google_sub, email, refresh_token_enc, scope, status, default_for_new_events, missing_files, connected_by, connected_at)
        VALUES (?, 'g-1', 'studio@gmail.com', 'v1.x.y', 'drive.file', 'ok', 0, 0, 'u', ?)`).bind(ev!.studio_id, now).run()
      const studio = await api('/studio', await mint({ cid, sub, purpose: 'api' }))
      expect(studio.json.drive).toMatchObject({ connected: true, email: 'studio@gmail.com', defaultForNewEvents: false })
      const inDrive = await api('/events', await mint({ cid, sub, purpose: 'api' }), { projectId: 'd-3', name: 'Kept in Drive', date: '2026-12-03T00:00:00.000Z', originalsIn: 'drive' })
      expect(inDrive.status).toBe(201)
      expect(inDrive.json.originalsIn).toBe('drive')
    } finally {
      off()
    }
  })

  it("imports from Studio AutoPilot's own picker into the project's gallery, and stops it", async () => {
    const key = btoa('k'.repeat(32))
    const keys = [...KEYS, 'PHOTO_QUEUE'] as const
    for (const k of keys) saved[k] = bag[k]
    const queued: unknown[] = []
    Object.assign(bag, { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs', DRIVE_TOKEN_KEY: key, GOOGLE_PICKER_API_KEY: 'pk', PHOTO_QUEUE: { send: async () => {}, sendBatch: async (m: unknown[]) => { queued.push(...m) } } })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } })
      if (url.href.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'at-sa', expires_in: 3600 })
      if (url.pathname === '/drive/v3/files') return json({ files: [{ id: 'fileSaHaldi001', name: 'H1.JPG', mimeType: 'image/jpeg', size: '100' }, { id: 'fileSaHaldiRaw', name: 'H2.CR3', mimeType: 'image/x-canon-cr3', size: '100' }] })
      if (url.pathname === '/drive/v3/files/folderSaHaldi1') return json({ id: 'folderSaHaldi1', name: 'Haldi', mimeType: 'application/vnd.google-apps.folder' })
      return new Response('unexpected', { status: 500 })
    }))
    try {
      const cid = uid()
      const sub = uid()
      const tok = () => mint({ cid, sub, purpose: 'api', cover: { plan: 'Pro', until: new Date(Date.now() + 86_400_000).toISOString(), photos: 100 } })
      // Nothing set up here yet: Drive is not connected.
      expectProblem(await api('/drive/picker', await tok()), 409, 'drive_not_connected')
      const g = await api('/events', await tok(), { projectId: 'sa-drive', name: 'Mehta Wedding', date: '2026-12-01T00:00:00.000Z' })
      const ev = await env.DB.prepare('SELECT studio_id FROM events WHERE id = ?').bind(g.json.eventId).first<{ studio_id: string }>()
      await env.DB.prepare(`INSERT INTO drive_connections (studio_id, google_sub, email, refresh_token_enc, scope, status, default_for_new_events, missing_files, connected_by, connected_at)
        VALUES (?, 'g-sa', 'studio@gmail.com', ?, 'drive.file', 'ok', 0, 0, 'u', ?)`).bind(ev!.studio_id, await seal(key, 'rt-sa'), new Date().toISOString()).run()

      expect((await api('/drive/picker', await tok())).json).toMatchObject({ accessToken: 'at-sa', apiKey: 'pk' })
      const picked = await api('/drive/expand', await tok(), { ids: ['folderSaHaldi1'] })
      expect(picked.json.items.map((i: { name: string; importable: boolean; folderPath: string }) => [i.name, i.importable, i.folderPath])).toEqual([['H1.JPG', true, 'Haldi'], ['H2.CR3', false, 'Haldi']])

      const items = [{ fileId: 'fileSaHaldi001', name: 'H1.JPG', size: 100, mimeType: 'image/jpeg', albumName: 'Haldi' }]
      expectProblem(await api('/events/not-a-project/drive-imports', await tok(), { name: 'Haldi', quality: 'web', items }), 404)
      const start = await api('/events/sa-drive/drive-imports', await tok(), { name: 'Haldi', quality: 'web', items })
      expect(start.status).toBe(201)
      expect(start.json).toMatchObject({ eventId: g.json.eventId, status: 'running', total: 1, albumsCreated: 1 })
      expect(queued).toHaveLength(1)
      expect((await api('/events/sa-drive/drive-imports', await tok())).json.items[0]).toMatchObject({ id: start.json.id, status: 'running' })

      // Another company cannot stop it, even knowing the project id and the import id.
      expectProblem(await call(`/v1/integrations/studioautopilot/events/sa-drive/drive-imports/${start.json.id}`, { method: 'DELETE', token: await mint({ purpose: 'api' }) }), 404)
      const stop = await call(`/v1/integrations/studioautopilot/events/sa-drive/drive-imports/${start.json.id}`, { method: 'DELETE', token: await tok() })
      expect(stop.json).toMatchObject({ status: 'cancelled', skipped: 1 })
    } finally {
      vi.unstubAllGlobals()
      for (const k of keys) bag[k] = saved[k]
    }
  })

  it('says Drive is not offered when the server has no Google keys', async () => {
    const r = await api('/studio', await mint({ purpose: 'api' }))
    expect(r.json.drive).toMatchObject({ available: false, connected: false })
  })
})

describe("Studio AutoPilot's plan covers Drive imports", () => {
  const api = (path: string, token: string, body?: unknown) => call(`/v1/integrations/studioautopilot${path}`, { token, body })
  const post = (path: string, token: string) => call(`/v1/integrations/studioautopilot${path}`, { token, method: 'POST' })
  const bag = env as unknown as Record<string, unknown>
  const KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DRIVE_TOKEN_KEY', 'GOOGLE_PICKER_API_KEY', 'PHOTO_QUEUE'] as const
  const key = btoa('k'.repeat(32))
  const until = new Date(Date.now() + 30 * 86_400_000).toISOString()
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ fileId: `fileCover${String(i).padStart(4, '0')}`, name: `C${i}.JPG`, size: 100, mimeType: 'image/jpeg', albumName: 'Wedding' }))

  async function connected(cid: string, sub: string, cover: unknown) {
    const g = await api('/events', await mint({ cid, sub, purpose: 'api', cover }), { projectId: 'cover-1', name: 'Covered wedding', date: '2026-12-01T00:00:00.000Z' })
    const ev = await env.DB.prepare('SELECT studio_id FROM events WHERE id = ?').bind(g.json.eventId).first<{ studio_id: string }>()
    await env.DB.prepare(`INSERT INTO drive_connections (studio_id, google_sub, email, refresh_token_enc, scope, status, default_for_new_events, missing_files, connected_by, connected_at)
      VALUES (?, ?, 'studio@gmail.com', ?, 'drive.file', 'ok', 0, 0, 'u', ?)`).bind(ev!.studio_id, `g-${cid}`, await seal(key, 'rt'), new Date().toISOString()).run()
    return ev!.studio_id
  }

  async function withDrive(run: () => Promise<void>) {
    const saved: Record<string, unknown> = {}
    for (const k of KEYS) saved[k] = bag[k]
    Object.assign(bag, { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs', DRIVE_TOKEN_KEY: key, GOOGLE_PICKER_API_KEY: 'pk', PHOTO_QUEUE: { send: async () => {}, sendBatch: async () => {} } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { headers: { 'content-type': 'application/json' } })))
    try { await run() } finally { vi.unstubAllGlobals(); for (const k of KEYS) bag[k] = saved[k] }
  }

  it('saves the cover from the token, reports it, and counts a covered import against it, not Frameline’s quota', async () => {
    await withDrive(async () => {
      const cid = uid()
      const sub = uid()
      const studioId = await connected(cid, sub, { plan: 'Diamond Pro', until, photos: 3 })
      const studio = await api('/studio', await mint({ cid, sub, purpose: 'api' }))
      expect(studio.json.cover).toMatchObject({ plan: 'Diamond Pro', photos: 3, used: 0, active: true })

      // Frameline's own quota is full, but the plan covers Drive imports: it starts, marked covered.
      await env.DB.prepare('UPDATE studios SET photos_used = photos_limit WHERE id = ?').bind(studioId).run()
      const start = await api('/events/cover-1/drive-imports', await mint({ cid, sub, purpose: 'api' }), { name: 'Wedding', quality: 'original', items: items(3) })
      expect(start.status).toBe(201)
      const row = await env.DB.prepare('SELECT covered FROM drive_imports WHERE id = ?').bind(start.json.id).first<{ covered: number }>()
      expect(row?.covered).toBe(1)

      // More than the plan's photos is refused in its own words.
      const big = await api('/events/cover-1/drive-imports', await mint({ cid, sub, purpose: 'api' }), { name: 'Too many', quality: 'web', items: items(4) })
      expectProblem(big, 402, 'cover_full')
      expect(big.json.detail).toContain('Diamond Pro plan includes 3 photos')
    })
  })

  it('refuses new photos once the plan covers nothing, and keeps the last cover when a token says nothing', async () => {
    await withDrive(async () => {
      const cid = uid()
      const sub = uid()
      const studioId = await connected(cid, sub, { plan: 'Pro', until, photos: 25000 })
      // A token without `cover` leaves it; an explicit null (Starter) clears it.
      expect((await api('/studio', await mint({ cid, sub, purpose: 'api' }))).json.cover).toMatchObject({ plan: 'Pro', photos: 25000 })
      expect((await post('/cover', await mint({ cid, sub, purpose: 'api', cover: null }))).json).toEqual({ linked: true })
      expect((await api('/studio', await mint({ cid, sub, purpose: 'api' }))).json.cover).toBeNull()

      await env.DB.prepare('UPDATE studios SET photos_used = photos_limit WHERE id = ?').bind(studioId).run()
      expectProblem(await api('/events/cover-1/drive-imports', await mint({ cid, sub, purpose: 'api' }), { name: 'Wedding', quality: 'web', items: items(1) }), 402, 'cover_none')
      // A cover that has ended covers nothing either.
      await post('/cover', await mint({ cid, sub, purpose: 'api', cover: { plan: 'Pro', until: new Date(Date.now() - 1000).toISOString(), photos: 25000 } }))
      expectProblem(await api('/events/cover-1/drive-imports', await mint({ cid, sub, purpose: 'api' }), { name: 'Wedding', quality: 'web', items: items(1) }), 402, 'cover_none')
    })
  })

  it('keeps nothing full-size here without a Frameline plan, and everything once the team gives one', async () => {
    await withDrive(async () => {
      const cid = uid()
      const sub = uid()
      const cover = { plan: 'Pro', until, photos: 25000 }
      const tok = () => mint({ cid, sub, purpose: 'api' })
      await connected(cid, sub, cover)
      const owner = sessionFrom((await sso(await mint({ cid, sub }))).headers.get('location')).accessToken
      const [g] = (await api('/events', await tok())).json.items
      const albums = (await call(`/v1/events/${g.eventId}/albums`, { token: owner })).json
      const guestAlbum = (Array.isArray(albums) ? albums : albums.items).find((a: { kind: string }) => a.kind === 'guest')
      const made = await call(`/v1/events/${g.eventId}/albums`, { token: owner, body: { name: 'Haldi' } })
      const upload = (albumId: string) => call(`/v1/events/${g.eventId}/uploads`, { token: owner, body: { albumId, quality: 'web', files: [{ filename: 'a.jpg', size: 10, contentType: 'image/jpeg' }] } })

      expect((await call('/v1/studio/usage', { token: owner })).json.storage).toBe('drive')
      expect((await api('/studio', await tok())).json).toMatchObject({ drive: { only: true }, ownPlan: null })
      // Only Drive galleries: this one takes nothing from a computer, and can't become a storage gallery.
      expect(g.photosFrom).toBe('drive')
      expectProblem(await call(`/v1/events/${g.eventId}/originals`, { method: 'PUT', token: owner, body: { in: 'frameline' } }), 409, 'gallery_kind_fixed')
      expectProblem(await call(`/v1/events/${g.eventId}/photos-from`, { method: 'PUT', token: owner, body: { from: 'computer' } }), 402, 'storage_plan')
      expectProblem(await call('/v1/events', { token: owner, body: { name: 'Here', date: '2026-12-02', city: '', type: 'wedding', preset: 'private-family', photosFrom: 'computer' } }), 402, 'storage_plan')
      expectProblem(await upload(guestAlbum.id), 402, 'storage_plan')
      expectProblem(await upload(made.json.id), 402, 'storage_plan')
      // One from before the split takes nothing from a computer either.
      await env.DB.prepare("UPDATE events SET photos_from = NULL, originals_in = 'drive' WHERE id = ?").bind(g.eventId).run()
      expectProblem(await upload(guestAlbum.id), 402, 'storage_plan')
      // Guests are not offered an upload either, whatever the event's own setting says.
      expect((await call(`/v1/public/events/${g.shortId}`)).json.settings.guestUploads).toBe(false)
      expectProblem(await upload(made.json.id), 402, 'storage_plan')
      // Starter covers nothing: no new photos through Drive either.
      await post('/cover', await mint({ cid, sub, purpose: 'api', cover: null }))
      expectProblem(await api('/events/cover-1/drive-imports', await tok(), { name: 'Wedding', quality: 'web', items: items(1) }), 402, 'cover_none')

      const given = await api('/plan', await tok(), { plan: 'studio' })
      expect(given.json.ownPlan).toMatchObject({ plan: 'studio' })
      expect((await call('/v1/studio/usage', { token: owner })).json).toMatchObject({ storage: 'frameline', photosLimit: 100_000 })
      await env.DB.prepare("UPDATE events SET originals_in = 'frameline' WHERE id = ?").bind(g.eventId).run()
      const here = await upload(made.json.id)
      expect(here.status).toBe(201)
      expect(here.json.mode).not.toBe('drive')
      expect((await call(`/v1/public/events/${g.shortId}`)).json.settings.guestUploads).toBe(true)

      expect((await api('/plan', await tok(), { plan: null })).json.ownPlan).toBeNull()
      expect((await call('/v1/studio/usage', { token: owner })).json.storage).toBe('drive')
      expectProblem(await api('/plan', await mint({ purpose: 'api' }), { plan: 'pro' }), 409, 'partner_studio_not_set_up')
    })
  })

  it('SA_DRIVE_ONLY off: storage here stays open, but a covered import still leaves the original in Drive', async () => {
    await withDrive(async () => {
      bag.SA_DRIVE_ONLY = 'off'
      try {
        const cid = uid()
        const sub = uid()
        await connected(cid, sub, { plan: 'Pro', until, photos: 25000 })
        const tok = () => mint({ cid, sub, purpose: 'api' })
        expect((await api('/studio', await tok())).json.drive.only).toBe(false)
        const start = await api('/events/cover-1/drive-imports', await tok(), { name: 'Wedding', quality: 'web', items: items(1) })
        expect((await env.DB.prepare('SELECT covered FROM drive_imports WHERE id = ?').bind(start.json.id).first<{ covered: number }>())?.covered).toBe(1)
        // Without a cover, Frameline's own quota as before.
        await post('/cover', await mint({ cid, sub, purpose: 'api', cover: null }))
        const own = await api('/events/cover-1/drive-imports', await tok(), { name: 'More', quality: 'web', items: items(2) })
        expect((await env.DB.prepare('SELECT covered FROM drive_imports WHERE id = ?').bind(own.json.id).first<{ covered: number }>())?.covered).toBe(0)
      } finally { delete bag.SA_DRIVE_ONLY }
    })
  })

  it('ignores a cover whose shape is wrong', async () => {
    const cid = uid()
    const sub = uid()
    await api('/events', await mint({ cid, sub, purpose: 'api', cover: { plan: 'Pro', until: 'soon', photos: -1 } }), { projectId: 'bad-cover', name: 'x', date: '2026-12-01T00:00:00.000Z' })
    expect((await api('/studio', await mint({ cid, sub, purpose: 'api' }))).json.cover).toBeNull()
  })
})

describe('who pressed WhatsApp us', () => {
  const list = (token: string, q = '') => call(`/v1/integrations/studioautopilot/interest${q}`, { token })

  it('keeps the studio, the page and what they wanted, and only Studio AutoPilot’s server reads it', async () => {
    const cid = uid()
    const { accessToken } = sessionFrom((await sso(await mint({ cid, cname: 'Ask Studio', name: 'Asha' }))).headers.get('location'))
    const page = `/plan-${cid.slice(0, 8)}`
    const press = await call('/v1/studio/interest', { token: accessToken, body: { want: 'the Pro plan, paid yearly', page } })
    expect(press.status).toBe(204)
    expectProblem(await call('/v1/studio/interest', { token: accessToken, body: { want: '  ', page } }), 422)
    expectProblem(await call('/v1/studio/interest', { body: { want: 'x', page } }), 401)

    await vi.waitFor(async () => {
      const r = await list(await mint({ cid: 'platform', purpose: 'api' }), '?days=7')
      expect(r.status).toBe(200)
      expect(r.json.items.filter((i: { page: string }) => i.page === page)).toEqual([
        expect.objectContaining({ companyId: cid, studio: 'Ask Studio', person: 'Asha', want: 'the Pro plan, paid yearly' }),
      ])
    })
    expectProblem(await list(accessToken), 401)
  })
})

describe('telling Studio AutoPilot a gallery changed', () => {
  const api = (path: string, token: string, body?: unknown) => call(`/v1/integrations/studioautopilot${path}`, { token, body })

  it('sends a PIN change on the next tick, signed, and only for galleries Studio AutoPilot made', async () => {
    const { queuePartnerNotice, sendPartnerNotices } = await import('../src/services/partner-notify')
    const cid = uid()
    const made = await api('/events', await mint({ cid, purpose: 'api' }), { projectId: 'p-pin', name: 'PIN test', date: '2026-12-01T00:00:00.000Z' })
    await queuePartnerNotice(env, made.json.eventId, 'pin')
    await queuePartnerNotice(env, 'ev_riya', 'pin') // made in Frameline itself: nobody to tell

    const seen: { url: string; auth: string; body: Record<string, unknown> }[] = []
    const sent = await sendPartnerNotices(env, (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: String((init.headers as Record<string, string>).Authorization), body: JSON.parse(String(init.body)) })
      return new Response(null, { status: 204 })
    }) as typeof fetch)
    expect(sent).toBe(1)
    expect(seen[0].url).toBe('https://sa.example/webhooks/frameline')
    expect(seen[0].body).toEqual({ type: 'gallery.changed', companyId: cid, projectId: 'p-pin', reasons: ['pin'] })

    const [head, body, sig] = seen[0].auth.replace('Bearer ', '').split('.')
    const key = await crypto.subtle.importKey('raw', enc.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
    const raw = Uint8Array.from(atob(sig.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0))
    expect(await crypto.subtle.verify('HMAC', key, raw, enc.encode(`${head}.${body}`))).toBe(true)
    expect(JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')))).toMatchObject({ iss: 'frameline', aud: 'studioautopilot', purpose: 'notice', cid })

    // Delivered once: nothing left to send.
    expect(await sendPartnerNotices(env, (async () => new Response(null, { status: 204 })) as unknown as typeof fetch)).toBe(0)
  })

  it('waits for uploads to go quiet, and retries when Studio AutoPilot does not answer', async () => {
    const { queuePartnerNotice, sendPartnerNotices } = await import('../src/services/partner-notify')
    const made = await api('/events', await mint({ purpose: 'api' }), { projectId: 'p-photos', name: 'Photos test', date: '2026-12-01T00:00:00.000Z' })
    await queuePartnerNotice(env, made.json.eventId, 'photos')
    const fail = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch
    expect(await sendPartnerNotices(env, fail)).toBe(0)
    const pending = await env.KV.get<{ due: number; reasons: string[] }>(`sa-out:${made.json.eventId}`, 'json')
    expect(pending!.reasons).toEqual(['photos'])
    expect(pending!.due).toBeGreaterThan(Math.floor(Date.now() / 1000) + 60)

    // A PIN change while photos wait goes now, carrying both reasons.
    await queuePartnerNotice(env, made.json.eventId, 'pin')
    expect(await sendPartnerNotices(env, fail)).toBe(0)
    const retry = await env.KV.get<{ attempts: number; reasons: string[] }>(`sa-out:${made.json.eventId}`, 'json')
    expect(retry).toMatchObject({ attempts: 1, reasons: ['photos', 'pin'] })
    await env.KV.delete(`sa-out:${made.json.eventId}`)
  })
})

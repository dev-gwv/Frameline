import { createRoute, z } from '@hono/zod-openapi'
import { and, asc, eq, gt, isNull } from 'drizzle-orm'
import { handleProblem } from '@frameline/shared'
import { getDb, schema } from '../db/client'
import { appConfig, studioOut, usageOut, watermarkOut, websiteOut } from '../db/mappers'
import { grantStudioPurchase, openStudioPayment, paymentMode } from '../services/payments'
import { PendingPayment } from '../schemas/domain'
import { Conflict, NotFound } from '../lib/errors'
import { newId, nowIso } from '../lib/ids'
import { toMinor, toMajor } from '../lib/money'
import { IdempotencyHeader, body, createRouter, json, problems, security } from '../lib/openapi'
import { membershipOf, requireAuth, requireStudio, userOf } from '../middleware/auth'
import { idempotent } from '../middleware/idempotency'
import {
  HandleCheck, MembershipView, Role, Studio, StudioPatch, TeamMember, Usage, User, WatermarkPatch, WatermarkSettings, Website, WebsitePatch,
} from '../schemas/domain'
import { audit, WHATSAPP_ASK } from '../services/audit'
import { getMailer } from '../services/mailer'
import { normalizeEmail } from '../services/provisioning'
import { emit } from '../services/realtime'
import { coverOf } from '../services/sa-cover'
import { driveOnly } from '../services/storage-plan'
import { inIds } from '../lib/sql'
import { countInviteMail } from '../services/mail-limits'

export const studioRoutes = createRouter()

async function loadStudio(db: ReturnType<typeof getDb>, id: string) {
  const [row] = await db.select().from(schema.studios).where(eq(schema.studios.id, id)).limit(1)
  if (!row) throw new NotFound('Studio', id)
  return row
}

// ── Me ─────────────────────────────────────────────────────────────────────
studioRoutes.openapi(createRoute({
  method: 'get', path: '/me', tags: ['Account'], summary: 'Current user and studio memberships', security,
  middleware: [requireAuth] as const,
  responses: { 200: json(z.object({ user: User, memberships: z.array(MembershipView) })), ...problems(401) },
}), async (c) => {
  const me = userOf(c)
  const db = getDb(c.env.DB)
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, me.id)).limit(1)
  if (!user) throw new NotFound('User', me.id)
  const rows = await db.select({ m: schema.memberships, name: schema.studios.name }).from(schema.memberships)
    .innerJoin(schema.studios, eq(schema.studios.id, schema.memberships.studioId))
    .where(eq(schema.memberships.userId, me.id)).orderBy(asc(schema.memberships.createdAt))
  return c.json({
    user: { id: user.id, email: user.email, name: user.name, hasPassword: !!user.passwordHash },
    memberships: rows.map((r) => ({ studioId: r.m.studioId, studioName: r.name, role: r.m.role, eventIds: r.m.eventIds })),
  }, 200)
})

studioRoutes.openapi(createRoute({
  method: 'patch', path: '/me', tags: ['Account'], summary: 'Update your name', security,
  middleware: [requireAuth] as const,
  request: { body: body(z.object({ name: z.string().trim().min(1).max(120) }).strict()) },
  responses: { 200: json(User), ...problems(401, 422) },
}), async (c) => {
  const me = userOf(c)
  const db = getDb(c.env.DB)
  await db.update(schema.users).set({ name: c.req.valid('json').name }).where(eq(schema.users.id, me.id)).run()
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, me.id)).limit(1)
  return c.json({ id: u.id, email: u.email, name: u.name, hasPassword: !!u.passwordHash }, 200)
})

// ── Studio ─────────────────────────────────────────────────────────────────
studioRoutes.openapi(createRoute({
  method: 'get', path: '/studio', tags: ['Studio'], summary: 'Get the current studio', security,
  description: 'The studio is chosen by the `X-Studio-Id` header, else your first membership.',
  middleware: [requireStudio('uploader')] as const,
  responses: { 200: json(Studio), ...problems(401, 403) },
}), async (c) => {
  const m = membershipOf(c)
  const studio = studioOut(await loadStudio(getDb(c.env.DB), m.studioId))
  // Billing details are for the people who run the studio, not a freelancer uploading to one event.
  return c.json(m.role === 'uploader' ? { ...studio, billing: undefined } : studio, 200)
})

studioRoutes.openapi(createRoute({
  method: 'patch', path: '/studio', tags: ['Studio'], summary: 'Update studio profile and branding', security,
  middleware: [requireStudio('editor', 'edit studio settings')] as const,
  request: { body: body(StudioPatch) },
  responses: { 200: json(Studio), ...problems(401, 403, 409, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const patch = c.req.valid('json')
  const db = getDb(c.env.DB)
  if (patch.handle) {
    const [taken] = await db.select({ id: schema.studios.id }).from(schema.studios).where(eq(schema.studios.handle, patch.handle)).limit(1)
    if (taken && taken.id !== m.studioId) throw new Conflict(`The handle "${patch.handle}" is taken. Try another.`, 'handle_taken')
  }
  const { services, testimonials, faq, socialLinks, portfolioLinks, app, ...columns } = patch
  const current = await loadStudio(db, m.studioId)
  const set: Partial<typeof schema.studios.$inferInsert> = { ...columns }
  // "" removes the logo (stored as no logo, not an empty address).
  if (columns.logoUrl === '') set.logoUrl = null
  if (services || testimonials || faq || socialLinks || portfolioLinks) {
    const prev = studioOut(current)
    set.profile = {
      services: services ?? prev.services, testimonials: testimonials ?? prev.testimonials, faq: faq ?? prev.faq,
      socialLinks: socialLinks ?? prev.socialLinks, portfolioLinks: portfolioLinks ?? prev.portfolioLinks,
    }
  }
  if (app) set.app = { ...appConfig(current.app), ...app }
  if (Object.keys(set).length) await db.update(schema.studios).set(set).where(eq(schema.studios.id, m.studioId)).run()
  audit(c, 'studio.update', { type: 'studio', id: m.studioId }, { fields: Object.keys(patch) })
  emit(c, m.studioId, 'studio')
  return c.json(studioOut(await loadStudio(db, m.studioId)), 200)
})

studioRoutes.openapi(createRoute({
  method: 'get', path: '/studio/handle-check', tags: ['Studio'], summary: 'Is this gallery address (handle) free?', security,
  description: 'Checks the format (3–40 lowercase letters, numbers or dashes), reserved words and other studios. `reason`: invalid, reserved, taken, or yours (this studio already has it; available).',
  middleware: [requireStudio('uploader')] as const,
  request: { query: z.object({ handle: z.string().max(80) }) },
  responses: { 200: json(HandleCheck), ...problems(401, 403, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const raw = c.req.valid('query').handle
  const bad = handleProblem(raw)
  if (bad) return c.json(bad, 200)
  const handle = raw.trim().toLowerCase()
  const [row] = await getDb(c.env.DB).select({ id: schema.studios.id }).from(schema.studios).where(eq(schema.studios.handle, handle)).limit(1)
  if (!row) return c.json({ handle, available: true }, 200)
  return c.json(row.id === m.studioId ? { handle, available: true, reason: 'yours' as const } : { handle, available: false, reason: 'taken' as const }, 200)
})

studioRoutes.openapi(createRoute({
  method: 'get', path: '/studio/usage', tags: ['Billing'], summary: 'Plan, photo usage and wallet', security,
  middleware: [requireStudio('uploader')] as const,
  responses: { 200: json(Usage), ...problems(401, 403) },
}), async (c) => {
  const db = getDb(c.env.DB)
  const { studioId, role } = membershipOf(c)
  const cover = await coverOf(db, studioId)
  return c.json({ ...usageOut(await loadStudio(db, studioId)), ...(role === 'uploader' ? { walletCredits: 0 } : {}), ...(cover ? { saCover: cover } : {}), storage: await driveOnly(c.env, db, studioId) ? 'drive' as const : 'frameline' as const }, 200)
})

studioRoutes.openapi(createRoute({
  method: 'post', path: '/studio/interest', tags: ['Billing'], summary: 'Someone pressed WhatsApp us', security,
  description: 'Kept so the team knows who to call: the studio, the page and what they wanted. WhatsApp opens whether or not this is saved, and pressing is not proof a message was sent.',
  middleware: [requireStudio('uploader')] as const,
  request: { body: body(z.object({ want: z.string().trim().min(1).max(200), page: z.string().trim().max(200).default('') })) },
  responses: { 204: { description: 'Saved' }, ...problems(401, 403, 422) },
}), async (c) => {
  const { studioId } = membershipOf(c)
  audit(c, WHATSAPP_ASK, { type: 'studio', id: studioId }, c.req.valid('json'))
  return c.body(null, 204)
})

studioRoutes.openapi(createRoute({
  method: 'post', path: '/studio/credits', tags: ['Billing'], summary: 'Add money to the wallet (owner)', security,
  description: 'Pays by card or UPI. With Razorpay keys: 202 with a pending `payment` whose `checkout` opens Razorpay Checkout; the money is added only by POST /v1/studio/payments/:id/confirm (or the webhook). Without keys: 503 `payments_not_configured` in production, simulated in development/test. Supports `Idempotency-Key`.',
  middleware: [requireStudio('owner', 'manage billing'), idempotent] as const,
  request: { headers: IdempotencyHeader, body: body(z.object({ amount: z.number().positive().max(1_000_000).multipleOf(0.01), method: z.enum(['card', 'upi']).default('card') })) },
  responses: { 200: json(z.object({ walletCredits: z.number() })), 202: json(z.object({ payment: PendingPayment }), 'Pay to finish'), ...problems(401, 403, 409, 422, 503) },
}), async (c) => {
  const m = membershipOf(c)
  const { amount, method } = c.req.valid('json')
  const db = getDb(c.env.DB)
  const purchase = { kind: 'credits' as const, amountPaise: toMinor(amount) }
  if (paymentMode(c.env) === 'razorpay') {
    return c.json({ payment: await openStudioPayment(c.env, db, m.studioId, c.get('user')?.id, purchase, method) }, 202)
  }
  await grantStudioPurchase(db, m.studioId, purchase, method)
  const row = await loadStudio(db, m.studioId)
  audit(c, 'billing.credits_added', { type: 'studio', id: m.studioId }, { amountPaise: toMinor(amount) })
  emit(c, m.studioId, 'usage', 'misc')
  return c.json({ walletCredits: toMajor(row.walletPaise) }, 200)
})

// ── Watermark & website ────────────────────────────────────────────────────
studioRoutes.openapi(createRoute({
  method: 'get', path: '/watermark', tags: ['Studio'], summary: 'Watermark settings', security,
  middleware: [requireStudio('uploader')] as const,
  responses: { 200: json(WatermarkSettings), ...problems(401, 403, 404) },
}), async (c) => {
  const [row] = await getDb(c.env.DB).select().from(schema.watermarks).where(eq(schema.watermarks.studioId, membershipOf(c).studioId)).limit(1)
  if (!row) throw new NotFound('Watermark')
  return c.json(watermarkOut(row.settings), 200)
})

studioRoutes.openapi(createRoute({
  method: 'patch', path: '/watermark', tags: ['Studio'], summary: 'Update watermark settings', security,
  middleware: [requireStudio('editor', 'change the watermark')] as const,
  request: { body: body(WatermarkPatch) },
  responses: { 200: json(WatermarkSettings), ...problems(401, 403, 404, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const patch = c.req.valid('json')
  const db = getDb(c.env.DB)
  const [row] = await db.select().from(schema.watermarks).where(eq(schema.watermarks.studioId, m.studioId)).limit(1)
  if (!row) throw new NotFound('Watermark')
  const next = watermarkOut({ ...row.settings, ...patch, applyTo: { ...row.settings.applyTo, ...(patch.applyTo ?? {}) } })
  await db.update(schema.watermarks).set({ settings: next, updatedAt: nowIso() }).where(eq(schema.watermarks.studioId, m.studioId)).run()
  emit(c, m.studioId, 'misc')
  return c.json(next, 200)
})

studioRoutes.openapi(createRoute({
  method: 'get', path: '/website', tags: ['Studio'], summary: 'Studio website', security,
  middleware: [requireStudio('uploader')] as const,
  responses: { 200: json(Website), ...problems(401, 403, 404) },
}), async (c) => {
  const [row] = await getDb(c.env.DB).select().from(schema.websites).where(eq(schema.websites.studioId, membershipOf(c).studioId)).limit(1)
  if (!row) throw new NotFound('Website')
  return c.json(websiteOut(row), 200)
})

studioRoutes.openapi(createRoute({
  method: 'patch', path: '/website', tags: ['Studio'], summary: 'Update the studio website', security,
  middleware: [requireStudio('editor', 'edit the website')] as const,
  request: { body: body(WebsitePatch) },
  responses: { 200: json(Website), ...problems(401, 403, 404, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const patch = c.req.valid('json')
  const db = getDb(c.env.DB)
  const w = schema.websites
  const [row] = await db.select().from(w).where(eq(w.studioId, m.studioId)).limit(1)
  if (!row) throw new NotFound('Website')
  await db.update(w).set({ ...patch, updatedAt: nowIso() }).where(eq(w.studioId, m.studioId)).run()
  const [next] = await db.select().from(w).where(eq(w.studioId, m.studioId)).limit(1)
  emit(c, m.studioId, 'misc')
  return c.json(websiteOut(next), 200)
})

// ── Team ───────────────────────────────────────────────────────────────────
export function accessLabel(role: 'owner' | 'editor' | 'uploader', eventNames: string[]): string {
  if (role === 'owner') return 'All events, billing, payouts'
  if (role === 'editor') return 'All events'
  return eventNames.length ? `${eventNames.join(', ')} only` : 'Assigned events only'
}

studioRoutes.openapi(createRoute({
  method: 'get', path: '/team', tags: ['Team'], summary: 'Studio members and pending invites', security,
  middleware: [requireStudio('editor', 'view the team')] as const,
  responses: { 200: json(z.object({ items: z.array(TeamMember), nextCursor: z.null() })), ...problems(401, 403) },
}), async (c) => {
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  const members = await db.select({ m: schema.memberships, u: schema.users }).from(schema.memberships)
    .innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(eq(schema.memberships.studioId, m.studioId)).orderBy(asc(schema.memberships.createdAt))
  const invites = await db.select().from(schema.teamInvites)
    .where(and(eq(schema.teamInvites.studioId, m.studioId), isNull(schema.teamInvites.acceptedAt), gt(schema.teamInvites.expiresAt, nowIso())))
  const eventIds = [...new Set([...members.flatMap((r) => r.m.eventIds), ...invites.flatMap((i) => i.eventIds)])]
  const names = new Map<string, string>()
  if (eventIds.length) {
    for (const e of await db.select({ id: schema.events.id, name: schema.events.name }).from(schema.events).where(inIds(schema.events.id, eventIds))) names.set(e.id, e.name)
  }
  const label = (role: 'owner' | 'editor' | 'uploader', ids: string[]) => accessLabel(role, ids.map((id) => names.get(id)).filter((x): x is string => !!x))
  const items = [
    ...members.map((r) => ({ id: r.u.id, name: r.u.name, email: r.u.email, role: r.m.role, access: label(r.m.role, r.m.eventIds), lastActive: r.m.lastActiveAt ?? r.u.lastActiveAt ?? '', eventIds: r.m.eventIds })),
    ...invites.map((i) => ({ id: i.id, name: i.email.split('@')[0], email: i.email, role: i.role, access: `${label(i.role, i.eventIds)} · invite pending`, lastActive: '', eventIds: i.eventIds, pending: true })),
  ]
  return c.json({ items, nextCursor: null }, 200)
})

studioRoutes.openapi(createRoute({
  method: 'post', path: '/team/invites', tags: ['Team'], summary: 'Invite a team member (owner)', security,
  description: 'Existing Frameline users are added immediately; others get an email invite that is accepted when they first sign in with that email.',
  middleware: [requireStudio('owner', 'manage the team'), idempotent] as const,
  request: {
    headers: IdempotencyHeader,
    body: body(z.object({ email: z.email().max(254).transform(normalizeEmail), role: Role, eventIds: z.array(z.string().max(64)).max(200).default([]) })),
  },
  responses: { 201: json(TeamMember, 'Invited'), ...problems(401, 403, 409, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const me = userOf(c)
  const { email, role, eventIds } = c.req.valid('json')
  const db = getDb(c.env.DB)
  if (eventIds.length) {
    const found = await db.select({ id: schema.events.id }).from(schema.events).where(and(eq(schema.events.studioId, m.studioId), inIds(schema.events.id, eventIds)))
    if (found.length !== new Set(eventIds).size) throw new NotFound('One or more events')
  }
  const assigned = role === 'uploader' ? eventIds : []
  const [existingUser] = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1)
  if (existingUser) {
    const [already] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.studioId, m.studioId), eq(schema.memberships.userId, existingUser.id))).limit(1)
    if (already) throw new Conflict(`${email} is already on the team.`, 'already_member')
    await db.insert(schema.memberships).values({ id: newId('mem'), studioId: m.studioId, userId: existingUser.id, role, eventIds: assigned, createdAt: nowIso() }).run()
    audit(c, 'team.member_added', { type: 'user', id: existingUser.id }, { role })
    emit(c, m.studioId, 'misc')
    return c.json({ id: existingUser.id, name: existingUser.name, email, role, access: accessLabel(role, []), lastActive: existingUser.lastActiveAt ?? '', eventIds: assigned }, 201)
  }
  const [pending] = await db.select().from(schema.teamInvites)
    .where(and(eq(schema.teamInvites.studioId, m.studioId), eq(schema.teamInvites.email, email), isNull(schema.teamInvites.acceptedAt), gt(schema.teamInvites.expiresAt, nowIso()))).limit(1)
  if (pending) throw new Conflict(`${email} already has a pending invite.`, 'invite_pending')
  await countInviteMail(c.env, m.studioId, 1)
  const id = newId('inv')
  await db.insert(schema.teamInvites).values({
    id, studioId: m.studioId, email, role, eventIds: assigned, invitedBy: me.id, createdAt: nowIso(), expiresAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
  }).run()
  const studio = await loadStudio(db, m.studioId)
  const link = `${c.env.APP_URL.replace(/\/$/, '')}/login?email=${encodeURIComponent(email)}`
  // The invite is saved either way; it is accepted at sign-in with this email, so a failed email only means the
  // owner tells the person (it used to answer 503, and a retry then hit "already has a pending invite").
  const emailSent = await getMailer(c.env).send({
    to: email,
    subject: `${me.name || 'A colleague'} invited you to ${studio.name} on Frameline`,
    text: `You've been invited to join ${studio.name} on Frameline as ${role}.\n\nSign in with this email address to accept: ${link}\n\nThe invite expires in 14 days.`,
  }).then(() => true, (e) => { console.error(JSON.stringify({ level: 'error', msg: 'invite email failed', error: String(e) })); return false })
  audit(c, 'team.invited', { type: 'invite', id }, { email, role })
  emit(c, m.studioId, 'misc')
  return c.json({ id, name: email.split('@')[0], email, role, access: `${accessLabel(role, [])} · invite pending`, lastActive: '', eventIds: assigned, pending: true, emailSent }, 201)
})

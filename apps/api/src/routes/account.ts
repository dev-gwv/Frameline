import { createRoute, z } from '@hono/zod-openapi'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { COUPONS, GST_RATE, PERIOD_DAYS, PLANS, planPrice } from '@frameline/shared'
import { getDb, schema } from '../db/client'
import { defaultNotificationPrefs, eventOut, purchaseOut, usageOut } from '../db/mappers'
import { AppError, Conflict, NotConfigured, NotFound, Unauthorized } from '../lib/errors'
import { newId, nowIso } from '../lib/ids'
import { toMajor, toMinor } from '../lib/money'
import { IdParam, IdempotencyHeader, NoContent, body, createRouter, json, problems, security } from '../lib/openapi'
import { PageQuery, afterCursor, pageOf, toPage } from '../lib/pagination'
import { membershipOf, requireStudio, userOf } from '../middleware/auth'
import { idempotent } from '../middleware/idempotency'
import { LedgerEntry, NotificationPrefs, PendingPayment, Purchase, Role, TeamMember, Usage, UsageBreakdown, UsageReport } from '../schemas/domain'
import { audit } from '../services/audit'
import { creditWallet, debitWallet, recordPurchase } from '../services/billing'
import { verifyCheckoutSignature } from '../services/orders'
import { inIds } from '../lib/sql'
import { grantStudioPurchase, openStudioPayment, paymentMode, settleStudioPayment } from '../services/payments'
import { emit } from '../services/realtime'
import { accessLabel } from './studio'

export const accountRoutes = createRouter()
const DAY = 86_400_000

async function studioRow(db: ReturnType<typeof getDb>, id: string) {
  const [row] = await db.select().from(schema.studios).where(eq(schema.studios.id, id)).limit(1)
  if (!row) throw new NotFound('Studio', id)
  return row
}

// ── Usage ──────────────────────────────────────────────────────────────────
export const CAPACITY_RULES = [
  'Each photo uploaded in web quality counts as 1.',
  'Each photo uploaded as an original counts as 2.',
  'Guest uploads use the space reserved for guests (the upload limit you set per event), not your photos.',
  'Deleting photos doesn’t give space back until the next billing period.',
  'Copies of a photo in another album don’t count again.',
]

accountRoutes.openapi(createRoute({
  method: 'get', path: '/studio/usage/breakdown', tags: ['Billing'], summary: 'How capacity is calculated, per event', security,
  middleware: [requireStudio('editor', 'view usage')] as const,
  responses: { 200: json(UsageBreakdown), ...problems(401, 403) },
}), async (c) => {
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  const st = await studioRow(db, m.studioId)
  const rows = await db.all<{ id: string; name: string; web: number; originals: number; guest: number }>(sql`
    SELECT e.id, e.name,
      coalesce(sum(CASE WHEN a.kind != 'guest' AND (p.quality = 'web' OR e.photos_from = 'drive') AND p.enhanced_from IS NULL AND p.copied_from IS NULL AND p.covered = 0 THEN 1 ELSE 0 END), 0) AS web,
      coalesce(sum(CASE WHEN a.kind != 'guest' AND p.quality = 'original' AND e.photos_from IS NOT 'drive' AND p.copied_from IS NULL AND p.covered = 0 THEN 1 ELSE 0 END), 0) AS originals,
      coalesce(sum(CASE WHEN a.kind = 'guest' THEN 1 ELSE 0 END), 0) AS guest
    FROM events e LEFT JOIN photos p ON p.event_id = e.id AND p.deleted_at IS NULL LEFT JOIN albums a ON a.id = p.album_id
    WHERE e.studio_id = ${m.studioId} AND e.deleted_at IS NULL GROUP BY e.id ORDER BY e.created_at DESC`)
  return c.json({
    limit: st.photosLimit, used: st.photosUsed, guestReserved: st.guestReserved,
    available: Math.max(0, st.photosLimit - st.photosUsed - st.guestReserved), rules: CAPACITY_RULES,
    events: rows.map((r) => ({ eventId: r.id, name: r.name, webPhotos: r.web, originals: r.originals, guestUploads: r.guest, counted: r.web + r.originals * 2 })),
  }, 200)
})

/** Text that a spreadsheet would run as a formula (an event named `=HYPERLINK(…)`) is kept as text by a leading '. */
const csvCell = (v: string | number | null) => { const x = v === null ? '' : typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v); return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x }

accountRoutes.openapi(createRoute({
  method: 'post', path: '/studio/usage/report', tags: ['Billing'], summary: 'Generate a usage report (CSV)', security,
  middleware: [requireStudio('editor', 'download reports')] as const,
  responses: { 202: json(UsageReport, 'Report generated'), ...problems(401, 403) },
}), async (c) => {
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  const events = await db.select().from(schema.events).where(and(eq(schema.events.studioId, m.studioId), isNull(schema.events.deletedAt))).orderBy(desc(schema.events.createdAt))
  const csv = [['Event', 'Short code', 'Date', 'Photos', 'Photo limit', 'Status', 'Expires'], ...events.map((e) => [e.name, e.shortId, e.date.slice(0, 10), e.photoCount, e.photoLimit, e.status, e.expiresAt.slice(0, 10)])]
    .map((r) => r.map(csvCell).join(',')).join('\n')
  // Small enough to build inline; large studios would move this to the queue (status 'processing' until done).
  const row = { id: newId('rep'), studioId: m.studioId, status: 'ready' as const, requestedAt: nowIso(), readyAt: nowIso(), csv }
  await db.insert(schema.usageReports).values(row).run()
  emit(c, m.studioId, 'usage')
  return c.json({ id: row.id, status: row.status, requestedAt: row.requestedAt, readyAt: row.readyAt, csv }, 202)
})

accountRoutes.openapi(createRoute({
  method: 'get', path: '/studio/usage/report', tags: ['Billing'], summary: 'Latest usage report', security,
  middleware: [requireStudio('editor', 'download reports')] as const,
  responses: { 200: json(z.object({ report: UsageReport.nullable() })), ...problems(401, 403) },
}), async (c) => {
  const t = schema.usageReports
  const [r] = await getDb(c.env.DB).select().from(t).where(eq(t.studioId, membershipOf(c).studioId)).orderBy(desc(t.requestedAt)).limit(1)
  return c.json({ report: r ? { id: r.id, status: r.status, requestedAt: r.requestedAt, ...(r.readyAt ? { readyAt: r.readyAt } : {}), ...(r.csv ? { csv: r.csv } : {}) } : null }, 200)
})

// ── Plan & wallet ──────────────────────────────────────────────────────────
const Billing = z.enum(['yearly', 'quarterly'])
const PayWith = z.enum(['wallet', 'card', 'upi'])

accountRoutes.openapi(createRoute({
  method: 'post', path: '/studio/plan', tags: ['Billing'], summary: 'Change plan (prorated, with GST) — owner', security,
  description: `Unused time on the current plan is taken off the new plan’s price (\`credit\`); GST ${GST_RATE * 100}% is added on top (\`gst\`, \`total\`). \`payWith: wallet\` takes \`total\` from the wallet in the same call (added money first, then sales; 402 \`insufficient_credits\` when short, and the plan doesn’t change). \`card\` / \`upi\` with Razorpay keys answers 202 with a pending \`payment\`: the plan changes only when POST /v1/studio/payments/:id/confirm (or the webhook) proves it. Without keys: 503 \`payments_not_configured\` in production, simulated in development/test. \`billing\` is the period (\`period\` is accepted as an older name).`,
  middleware: [requireStudio('owner', 'change the plan'), idempotent] as const,
  request: {
    headers: IdempotencyHeader,
    body: body(z.object({ planId: z.enum(['starter', 'studio', 'pro', 'agency']), billing: Billing.optional(), period: Billing.optional(), payWith: PayWith.default('card') })
      .refine((b) => b.billing || b.period, { message: 'Choose yearly or quarterly billing', path: ['billing'] })),
  },
  responses: {
    200: json(z.object({ usage: Usage, charged: z.number(), credit: z.number(), gst: z.number(), total: z.number(), payWith: PayWith, purchase: Purchase.nullable() })),
    202: json(z.object({ payment: PendingPayment }), 'Pay to finish'),
    ...problems(401, 402, 403, 409, 422, 503),
  },
}), async (c) => {
  const m = membershipOf(c)
  const input = c.req.valid('json')
  const planId = input.planId
  const period = (input.billing ?? input.period)!
  const payWith = input.payWith
  const db = getDb(c.env.DB)
  const st = await studioRow(db, m.studioId)
  // A trial of a plan, or one that has ended, isn't having it: buying it must work.
  const ended = Date.parse(st.validTill) < Date.now()
  if (st.planId === planId && st.planPeriod === period && !st.onTrial && !ended) throw new Conflict('You are already on this plan.', 'same_plan')
  const current = PLANS.find((p) => p.id === st.planId)!
  const next = PLANS.find((p) => p.id === planId)!
  const remainingDays = Math.max(0, (Date.parse(st.validTill) - Date.now()) / DAY)
  // Nothing was paid for a trial, so its unused days are worth nothing.
  const credit = st.onTrial ? 0 : Math.round(planPrice(current, st.planPeriod) * Math.min(1, remainingDays / PERIOD_DAYS[st.planPeriod]))
  const charged = Math.max(0, planPrice(next, period) - credit)
  const gstPaise = Math.round(toMinor(charged) * GST_RATE)
  const totalPaise = toMinor(charged) + gstPaise
  const label = `${next.name} plan · ${period}`
  const plan = {
    kind: 'plan' as const, planId, period, totalPaise, charged, credit, gstPaise,
    label: `${label}${credit ? ` (₹${credit} off for unused time)` : ''}`,
  }
  // Card/UPI with something to pay: nothing changes until the payment is proven (confirm or webhook).
  if (payWith !== 'wallet' && totalPaise > 0 && paymentMode(c.env) === 'razorpay') {
    return c.json({ payment: await openStudioPayment(c.env, db, m.studioId, c.get('user')?.id, plan, payWith) }, 202)
  }
  // Take the money first: a short wallet (402) leaves the plan as it was.
  if (payWith === 'wallet' && totalPaise > 0) await debitWallet(db, m.studioId, totalPaise, label)
  // Nothing to pay (unused time covered it) records no purchase and no invoice.
  const purchase = await grantStudioPurchase(db, m.studioId, plan, payWith === 'wallet' ? 'credits' : payWith)
  audit(c, 'billing.plan_changed', { type: 'studio', id: m.studioId }, { from: st.planId, to: planId, period, charged, payWith })
  emit(c, m.studioId, 'usage', 'misc')
  return c.json({
    usage: usageOut(await studioRow(db, m.studioId)), charged, credit, gst: toMajor(gstPaise), total: toMajor(totalPaise), payWith, purchase: purchase ? purchaseOut(purchase) : null,
  }, 200)
})

accountRoutes.openapi(createRoute({
  method: 'post', path: '/studio/payments/{id}/confirm', tags: ['Billing'], summary: 'Finish a card/UPI purchase after Razorpay Checkout — owner', security,
  description: 'Verifies Checkout’s signature (HMAC-SHA256 of `order_id|payment_id` with RAZORPAY_KEY_SECRET), then applies the purchase exactly once and answers with what the original call would have (`result`). Idempotent; the webhook does the same server to server.',
  middleware: [requireStudio('owner', 'pay')] as const,
  request: { params: IdParam, body: body(z.object({ providerOrderId: z.string().max(128), paymentId: z.string().max(128), signature: z.string().max(256) })) },
  responses: { 200: json(z.object({ id: z.string(), kind: z.enum(['credits', 'plan', 'renewal', 'pack']), status: z.literal('paid'), result: z.unknown() })), ...problems(401, 403, 404, 409, 501) },
}), async (c) => {
  if (!c.env.RAZORPAY_KEY_SECRET) throw new NotConfigured('Payments', 'Online payments are not configured (RAZORPAY_KEY_SECRET).')
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  const sp = schema.studioPayments
  const [row] = await db.select().from(sp).where(and(eq(sp.id, c.req.valid('param').id), eq(sp.studioId, m.studioId))).limit(1)
  if (!row) throw new NotFound('Payment', c.req.valid('param').id)
  const input = c.req.valid('json')
  if (row.providerOrderId !== input.providerOrderId) throw new AppError(409, 'payment_mismatch', 'Conflict', 'This payment belongs to a different purchase.')
  if (!(await verifyCheckoutSignature(c.env.RAZORPAY_KEY_SECRET, input.providerOrderId, input.paymentId, input.signature))) {
    throw new Unauthorized('The payment signature is invalid.', 'invalid_signature')
  }
  const { changed } = await settleStudioPayment(db, row, input.paymentId)
  if (changed) {
    audit(c, 'billing.payment_settled', { type: 'studio', id: m.studioId }, { paymentId: row.id, kind: row.kind, amountPaise: row.amountPaise })
    emit(c, m.studioId, 'usage', 'misc', 'events')
  }
  return c.json({ id: row.id, kind: row.kind, status: 'paid' as const, result: await purchaseResult(db, m.studioId, row) }, 200)
})

/** What the original purchase call answers once it is paid, so the client's promise resolves with the same shape. */
async function purchaseResult(db: ReturnType<typeof getDb>, studioId: string, paid: typeof schema.studioPayments.$inferSelect) {
  // Re-read: settling writes which purchase it made into the payload.
  const [row] = await db.select().from(schema.studioPayments).where(eq(schema.studioPayments.id, paid.id)).limit(1)
  const p = row.payload as Record<string, unknown>
  const [purchase] = typeof p.purchaseId === 'string'
    ? await db.select().from(schema.purchases).where(and(eq(schema.purchases.id, p.purchaseId), eq(schema.purchases.studioId, studioId))).limit(1)
    : []
  if (row.kind === 'credits') return { walletCredits: toMajor((await studioRow(db, studioId)).walletPaise) }
  if (row.kind === 'plan') {
    return {
      usage: usageOut(await studioRow(db, studioId)), charged: p.charged, credit: p.credit, gst: toMajor(Number(p.gstPaise)),
      total: toMajor(row.amountPaise), payWith: row.method, purchase: purchase ? purchaseOut(purchase) : null,
    }
  }
  const [ev] = await db.select().from(schema.events).where(and(eq(schema.events.id, String(p.eventId)), eq(schema.events.studioId, studioId))).limit(1)
  const event = ev ? eventOut(ev) : null
  return row.kind === 'renewal'
    ? { event, charged: toMajor(row.amountPaise), payWith: 'card' }
    : { event, charged: toMajor(row.amountPaise), purchase: purchase ? purchaseOut(purchase) : null }
}

accountRoutes.openapi(createRoute({
  method: 'put', path: '/studio/renewal-multiplier', tags: ['Billing'], summary: 'Set the client renewal price multiplier — owner', security,
  middleware: [requireStudio('owner', 'change renewal pricing')] as const,
  request: { body: body(z.object({ multiplier: z.number().min(1).max(10) })) },
  responses: { 200: json(Usage), ...problems(401, 403, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  await db.update(schema.studios).set({ renewalMultiplier: c.req.valid('json').multiplier }).where(eq(schema.studios.id, m.studioId)).run()
  emit(c, m.studioId, 'usage')
  return c.json(usageOut(await studioRow(db, m.studioId)), 200)
})

accountRoutes.openapi(createRoute({
  method: 'post', path: '/studio/coupons', tags: ['Billing'], summary: 'Redeem a coupon — owner', security,
  middleware: [requireStudio('owner', 'redeem coupons'), idempotent] as const,
  request: { headers: IdempotencyHeader, body: body(z.object({ code: z.string().trim().min(3).max(40).transform((s) => s.toUpperCase()) })) },
  responses: { 200: json(z.object({ credits: z.number(), walletCredits: z.number() })), ...problems(401, 403, 404, 409, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const { code } = c.req.valid('json')
  const credits = COUPONS[code]
  if (!credits) throw new AppError(404, 'invalid_coupon', 'Invalid coupon', 'That coupon code isn’t valid. Check the spelling and try again.')
  const db = getDb(c.env.DB)
  const st = schema.studios
  // Atomic "not used yet" check on the JSON list of redeemed codes.
  const res = await db.update(st).set({ couponsRedeemed: sql`json_insert(${st.couponsRedeemed}, '$[#]', ${code})` })
    .where(and(eq(st.id, m.studioId), sql`NOT EXISTS (SELECT 1 FROM json_each(${st.couponsRedeemed}) WHERE value = ${code})`)).run()
  if (res.meta.changes === 0) throw new Conflict('This coupon was already used on your account.', 'coupon_used')
  await creditWallet(db, m.studioId, toMinor(credits), `Coupon ${code}`)
  await recordPurchase(db, m.studioId, { description: `Coupon ${code} · ₹${credits} added to wallet`, kind: 'coupon', amountPaise: 0, method: 'coupon' })
  emit(c, m.studioId, 'usage', 'misc')
  return c.json({ credits, walletCredits: toMajor((await studioRow(db, m.studioId)).walletPaise) }, 200)
})

accountRoutes.openapi(createRoute({
  method: 'post', path: '/studio/credits/spend', tags: ['Billing'], summary: 'Pay from the wallet', security,
  description: 'Debits the wallet: prepaid first, then store earnings, with one `credits-used` ledger line per pot (the response `entry` is the first). 402 when prepaid + earnings are short.',
  middleware: [requireStudio('owner', 'spend from the wallet'), idempotent] as const,
  request: { headers: IdempotencyHeader, body: body(z.object({ amount: z.number().positive().max(1_000_000).multipleOf(0.01), description: z.string().trim().min(1).max(200) })) },
  responses: { 200: json(z.object({ walletCredits: z.number(), entry: LedgerEntry })), ...problems(401, 402, 403, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const { amount, description } = c.req.valid('json')
  const db = getDb(c.env.DB)
  const entry = await debitWallet(db, m.studioId, toMinor(amount), description)
  emit(c, m.studioId, 'usage', 'misc')
  return c.json({ walletCredits: toMajor((await studioRow(db, m.studioId)).walletPaise), entry }, 200)
})

accountRoutes.openapi(createRoute({
  method: 'get', path: '/purchases', tags: ['Billing'], summary: 'What the studio bought from Frameline — owner', security,
  middleware: [requireStudio('owner', 'view billing')] as const,
  request: { query: PageQuery },
  responses: { 200: json(pageOf(Purchase, 'PurchasePage')), ...problems(401, 403) },
}), async (c) => {
  const { limit, cursor } = c.req.valid('query')
  const t = schema.purchases
  const rows = await getDb(c.env.DB).select().from(t).where(and(eq(t.studioId, membershipOf(c).studioId), afterCursor(t.at, t.id, 'desc', cursor)))
    .orderBy(desc(t.at), desc(t.id)).limit(limit + 1)
  return c.json(toPage(rows, limit, (r) => [r.at, r.id], purchaseOut), 200)
})

// ── Notification preferences (per member) ──────────────────────────────────
accountRoutes.openapi(createRoute({
  method: 'get', path: '/me/notifications', tags: ['Account'], summary: 'Your notification preferences for this studio', security,
  middleware: [requireStudio('uploader')] as const,
  responses: { 200: json(NotificationPrefs), ...problems(401, 403) },
}), async (c) => {
  const m = membershipOf(c)
  const [row] = await getDb(c.env.DB).select({ p: schema.memberships.notificationPrefs }).from(schema.memberships).where(eq(schema.memberships.id, m.id)).limit(1)
  return c.json(row?.p ?? defaultNotificationPrefs(userOf(c).email), 200)
})

accountRoutes.openapi(createRoute({
  method: 'put', path: '/me/notifications', tags: ['Account'], summary: 'Update notification preferences', security,
  middleware: [requireStudio('uploader')] as const,
  request: { body: body(NotificationPrefs.partial().strict()) },
  responses: { 200: json(NotificationPrefs), ...problems(401, 403, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  const [row] = await db.select({ p: schema.memberships.notificationPrefs }).from(schema.memberships).where(eq(schema.memberships.id, m.id)).limit(1)
  const next = { ...(row?.p ?? defaultNotificationPrefs(userOf(c).email)), ...c.req.valid('json') }
  await db.update(schema.memberships).set({ notificationPrefs: next }).where(eq(schema.memberships.id, m.id)).run()
  emit(c, m.studioId, 'misc')
  return c.json(next, 200)
})

// ── Team member changes ────────────────────────────────────────────────────
async function ownerCount(db: ReturnType<typeof getDb>, studioId: string) {
  const [r] = await db.select({ n: sql<number>`count(*)` }).from(schema.memberships).where(and(eq(schema.memberships.studioId, studioId), eq(schema.memberships.role, 'owner')))
  return Number(r?.n ?? 0)
}

accountRoutes.openapi(createRoute({
  method: 'patch', path: '/team/{id}', tags: ['Team'], summary: 'Change a member’s role or assigned events — owner', security,
  description: '`id` is the user id of a member, or the id of a pending invite.',
  middleware: [requireStudio('owner', 'manage the team')] as const,
  request: { params: IdParam, body: body(z.object({ role: Role, eventIds: z.array(z.string().max(128)).max(200) }).partial().strict()) },
  responses: { 200: json(TeamMember), ...problems(401, 403, 404, 409, 422) },
}), async (c) => {
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  const id = c.req.valid('param').id
  const patch = c.req.valid('json')
  /** The ids to keep: every one must be an event of this studio, except one they already had that was deleted since (dropped). */
  const checkEvents = async (ids: string[] | undefined, held: string[]) => {
    if (!ids?.length) return ids
    const found = new Set((await db.select({ id: schema.events.id }).from(schema.events).where(and(eq(schema.events.studioId, m.studioId), inIds(schema.events.id, ids)))).map((e) => e.id))
    if (ids.some((x) => !found.has(x) && !held.includes(x))) throw new NotFound('One or more events')
    return [...new Set(ids)].filter((x) => found.has(x))
  }
  const names = async (ids: string[]) => ids.length ? (await db.select({ name: schema.events.name }).from(schema.events).where(inIds(schema.events.id, ids))).map((e) => e.name) : []
  const [row] = await db.select({ m: schema.memberships, u: schema.users }).from(schema.memberships).innerJoin(schema.users, eq(schema.users.id, schema.memberships.userId))
    .where(and(eq(schema.memberships.studioId, m.studioId), eq(schema.memberships.userId, id))).limit(1)
  if (row) {
    const role = patch.role ?? row.m.role
    if (row.m.role === 'owner' && role !== 'owner' && (await ownerCount(db, m.studioId)) <= 1) throw new Conflict('A studio needs at least one owner. Make someone else owner first.', 'last_owner')
    const eventIds = role === 'uploader' ? ((await checkEvents(patch.eventIds, row.m.eventIds)) ?? row.m.eventIds) : []
    await db.update(schema.memberships).set({ role, eventIds }).where(eq(schema.memberships.id, row.m.id)).run()
    audit(c, 'team.member_updated', { type: 'user', id }, { role, eventIds })
    emit(c, m.studioId, 'misc')
    return c.json({ id, name: row.u.name, email: row.u.email, role, access: accessLabel(role, await names(eventIds)), lastActive: row.m.lastActiveAt ?? '', eventIds }, 200)
  }
  const [inv] = await db.select().from(schema.teamInvites).where(and(eq(schema.teamInvites.id, id), eq(schema.teamInvites.studioId, m.studioId))).limit(1)
  if (!inv || inv.acceptedAt) throw new NotFound('Team member', id)
  const role = patch.role ?? inv.role
  const eventIds = role === 'uploader' ? ((await checkEvents(patch.eventIds, inv.eventIds)) ?? inv.eventIds) : []
  await db.update(schema.teamInvites).set({ role, eventIds }).where(eq(schema.teamInvites.id, id)).run()
  emit(c, m.studioId, 'misc')
  return c.json({ id, name: inv.email.split('@')[0], email: inv.email, role, access: `${accessLabel(role, await names(eventIds))} · invite pending`, lastActive: '', eventIds, pending: true }, 200)
})

accountRoutes.openapi(createRoute({
  method: 'delete', path: '/team/{id}', tags: ['Team'], summary: 'Remove a member or cancel an invite — owner', security,
  middleware: [requireStudio('owner', 'manage the team')] as const,
  request: { params: IdParam },
  responses: { 204: NoContent, ...problems(401, 403, 404, 409) },
}), async (c) => {
  const m = membershipOf(c)
  const db = getDb(c.env.DB)
  const id = c.req.valid('param').id
  const [row] = await db.select().from(schema.memberships).where(and(eq(schema.memberships.studioId, m.studioId), eq(schema.memberships.userId, id))).limit(1)
  if (row) {
    if (row.role === 'owner' && (await ownerCount(db, m.studioId)) <= 1) throw new Conflict('You can’t remove the only owner.', 'last_owner')
    await db.batch([
      db.delete(schema.memberships).where(eq(schema.memberships.id, row.id)),
      // End their sessions' access to this studio immediately: access tokens are re-checked against memberships on every call.
    ])
    audit(c, 'team.member_removed', { type: 'user', id })
  } else {
    const res = await db.delete(schema.teamInvites).where(and(eq(schema.teamInvites.id, id), eq(schema.teamInvites.studioId, m.studioId))).run()
    if (res.meta.changes === 0) throw new NotFound('Team member', id)
    audit(c, 'team.invite_cancelled', { type: 'invite', id })
  }
  emit(c, m.studioId, 'misc')
  return c.body(null, 204)
})


import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type {
  EventHost, EventSettings, Exif, GuestLinkPayload, ShippingAddress, StudioBilling, NotificationPrefs, StoreSettings, StudioAppConfig, StudioFaq, StudioService,
  StudioTestimonial, SocialLink, Tone, WatermarkSettings, WebsiteSection,
} from '@frameline/shared'

export interface StudioProfileJson {
  services: StudioService[]
  testimonials: StudioTestimonial[]
  faq: StudioFaq[]
  socialLinks: SocialLink[]
  portfolioLinks: string[]
}

/**
 * D1 schema. Conventions:
 * - ids are prefixed random strings; timestamps are ISO-8601 UTC strings (sortable as text)
 * - money is integer minor units (paise) in columns suffixed `_paise`
 * - JSON columns hold small nested value objects that are always read with their row
 */

const ts = (name: string) => text(name)
const bool = (name: string) => integer(name, { mode: 'boolean' })
const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>()

// ── Identity ────────────────────────────────────────────────────────────────
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  passwordHash: text('password_hash'),
  googleSub: text('google_sub'),
  emailVerifiedAt: ts('email_verified_at'),
  createdAt: ts('created_at').notNull(),
  lastActiveAt: ts('last_active_at'),
}, (t) => [uniqueIndex('users_email_uq').on(t.email), uniqueIndex('users_google_uq').on(t.googleSub)])

export const otpCodes = sqliteTable('otp_codes', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  consumedAt: ts('consumed_at'),
  ip: text('ip'),
}, (t) => [index('otp_email_idx').on(t.email, t.createdAt)])

export const refreshTokens = sqliteTable('refresh_tokens', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  familyId: text('family_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at'),
  revokedReason: text('revoked_reason'),
  replacedBy: text('replaced_by'),
  userAgent: text('user_agent'),
  ip: text('ip'),
}, (t) => [uniqueIndex('refresh_hash_uq').on(t.tokenHash), index('refresh_family_idx').on(t.familyId), index('refresh_user_idx').on(t.userId)])

// ── Studios & team ──────────────────────────────────────────────────────────
export const studios = sqliteTable('studios', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  handle: text('handle').notNull(),
  logoUrl: text('logo_url'),
  brandColor: text('brand_color').notNull().default('#8C2F39'),
  phone: text('phone').notNull().default(''),
  email: text('email').notNull().default(''),
  website: text('website'),
  instagram: text('instagram'),
  city: text('city').notNull().default(''),
  followCode: text('follow_code').notNull(),
  about: text('about'),
  // plan & usage
  planId: text('plan_id', { enum: ['starter', 'studio', 'pro', 'agency'] }).notNull().default('starter'),
  planPeriod: text('plan_period', { enum: ['yearly', 'quarterly'] }).notNull().default('yearly'),
  validTill: ts('valid_till').notNull(),
  /** On the free trial a new studio starts with (provisioning), until it first gets a plan; validTill is the trial's end. */
  onTrial: bool('on_trial').notNull().default(false),
  photosUsed: integer('photos_used').notNull().default(0),
  photosLimit: integer('photos_limit').notNull().default(50_000),
  guestReserved: integer('guest_reserved').notNull().default(0),
  walletPaise: integer('wallet_paise').notNull().default(0),
  renewalMultiplier: real('renewal_multiplier').notNull().default(2),
  createdAt: ts('created_at').notNull(),
  coverUrl: text('cover_url'),
  studioType: text('studio_type'),
  referralSource: text('referral_source'),
  profile: json<StudioProfileJson>('profile'),
  app: json<StudioAppConfig>('app'),
  followers: integer('followers').notNull().default(0),
  couponsRedeemed: json<string[]>('coupons_redeemed').notNull().default(sql`'[]'`),
  storeSettings: json<StoreSettings>('store_settings'),
  billing: json<StudioBilling>('billing'),
  whatsapp: text('whatsapp'),
  /**
   * What the studio's Studio AutoPilot plan covers here (Pro and Studio Max, or its trial): Google Drive imports
   * and their galleries, up to `saCoverPhotos` photos kept, until `saCoverUntil`. Sent with every Studio AutoPilot
   * token (`cover`); null for a studio not joined to Studio AutoPilot, or on a plan that covers nothing.
   */
  saCoverPlan: text('sa_cover_plan'),
  saCoverUntil: ts('sa_cover_until'),
  saCoverPhotos: integer('sa_cover_photos').notNull().default(0),
}, (t) => [uniqueIndex('studios_handle_uq').on(t.handle), uniqueIndex('studios_follow_uq').on(t.followCode)])

export const memberships = sqliteTable('memberships', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull().references(() => studios.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role', { enum: ['owner', 'editor', 'uploader'] }).notNull(),
  /** Uploaders only: events they may upload to. */
  eventIds: json<string[]>('event_ids').notNull().default(sql`'[]'`),
  createdAt: ts('created_at').notNull(),
  lastActiveAt: ts('last_active_at'),
  notificationPrefs: json<NotificationPrefs>('notification_prefs'),
}, (t) => [uniqueIndex('memberships_uq').on(t.studioId, t.userId), index('memberships_user_idx').on(t.userId)])

export const teamInvites = sqliteTable('team_invites', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull().references(() => studios.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  role: text('role', { enum: ['owner', 'editor', 'uploader'] }).notNull(),
  eventIds: json<string[]>('event_ids').notNull().default(sql`'[]'`),
  invitedBy: text('invited_by').notNull(),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  acceptedAt: ts('accepted_at'),
}, (t) => [index('invites_email_idx').on(t.email), index('invites_studio_idx').on(t.studioId)])

/**
 * What a partner product's ids are here (Studio AutoPilot first). One row per (provider, kind, external id):
 * - kind 'studio': the partner's company id → our studio id
 * - kind 'user':   the partner's user id → our user id (never matched by email alone: partner team logins
 *                  may carry any email, so an email match could hand someone else's account over)
 * - kind 'event':  `<company id>:<project id>` → our event id, so one project makes one gallery
 */
export const partnerLinks = sqliteTable('partner_links', {
  provider: text('provider').notNull(),
  kind: text('kind', { enum: ['studio', 'user', 'event'] }).notNull(),
  externalId: text('external_id').notNull(),
  localId: text('local_id').notNull(),
  createdAt: ts('created_at').notNull(),
}, (t) => [primaryKey({ columns: [t.provider, t.kind, t.externalId] }), index('partner_links_local_idx').on(t.provider, t.kind, t.localId)])

/**
 * A studio's own purchase paid by card or UPI (wallet top-up, plan, renewal, photo pack), waiting for Razorpay.
 * Nothing is granted when the row is made: the purchase is applied once, when the checkout signature or the
 * webhook proves the payment (status pending → paid, compare-and-set). `payload` holds what was priced when the
 * checkout was opened, so the price cannot change between paying and applying.
 */
export const studioPayments = sqliteTable('studio_payments', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull().references(() => studios.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['credits', 'plan', 'renewal', 'pack'] }).notNull(),
  method: text('method', { enum: ['card', 'upi'] }).notNull(),
  amountPaise: integer('amount_paise').notNull(),
  payload: json<Record<string, unknown>>('payload').notNull(),
  status: text('status', { enum: ['pending', 'paid'] }).notNull().default('pending'),
  providerOrderId: text('provider_order_id').notNull(),
  providerPaymentId: text('provider_payment_id'),
  createdBy: text('created_by'),
  createdAt: ts('created_at').notNull(),
  paidAt: ts('paid_at'),
}, (t) => [uniqueIndex('studio_payments_provider_uq').on(t.providerOrderId), index('studio_payments_studio_idx').on(t.studioId, t.createdAt)])

// ── Events, albums, photos ──────────────────────────────────────────────────
export const events = sqliteTable('events', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull().references(() => studios.id, { onDelete: 'cascade' }),
  shortId: text('short_id').notNull(),
  name: text('name').notNull(),
  type: text('type').notNull(),
  date: ts('date').notNull(),
  endDate: ts('end_date'),
  city: text('city').notNull().default(''),
  status: text('status', { enum: ['live', 'uploading', 'expiring', 'draft', 'archived'] }).notNull().default('draft'),
  photoCount: integer('photo_count').notNull().default(0),
  photoLimit: integer('photo_limit').notNull().default(2000),
  visits: json<{ web: number; android: number; ios: number }>('visits').notNull(),
  faceMatches: integer('face_matches').notNull().default(0),
  expiresAt: ts('expires_at').notNull(),
  createdAt: ts('created_at').notNull(),
  coverTones: json<[Tone, Tone, Tone]>('cover_tones').notNull(),
  coverPhotoId: text('cover_photo_id'),
  settings: json<EventSettings>('settings').notNull(),
  hosts: json<EventHost[]>('hosts').notNull().default(sql`'[]'`),
  highlights: bool('highlights').notNull().default(true),
  plan: text('plan', { enum: ['subscription', 'pack', 'trial'] }).notNull().default('subscription'),
  deletedAt: ts('deleted_at'),
  /** Where new full-size files go: R2 (`frameline`) or the studio's connected Google Drive (`drive`). */
  originalsIn: text('originals_in', { enum: ['frameline', 'drive'] }).notNull().default('frameline'),
  /** Where its photos come from, never both: Google Drive or a computer. Null: from before the split, or not decided yet (services/gallery-kind.ts). */
  photosFrom: text('photos_from', { enum: ['drive', 'computer'] }),
  /** The event's folder in the studio's Drive (Frameline / <event>), made on the first Drive upload. */
  driveFolderId: text('drive_folder_id'),
}, (t) => [uniqueIndex('events_short_uq').on(t.shortId), index('events_studio_idx').on(t.studioId, t.createdAt)])

export const albums = sqliteTable('albums', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  studioId: text('studio_id').notNull(),
  name: text('name').notNull(),
  order: integer('sort_order').notNull().default(0),
  photoCount: integer('photo_count').notNull().default(0),
  kind: text('kind', { enum: ['album', 'guest', 'store'] }).notNull().default('album'),
  coverPhotoId: text('cover_photo_id'),
  firstCapture: ts('first_capture'),
  lastCapture: ts('last_capture'),
  createdAt: ts('created_at').notNull(),
  deletedAt: ts('deleted_at'),
  /** The album's folder inside the event's Drive folder (originals in Drive). */
  driveFolderId: text('drive_folder_id'),
}, (t) => [index('albums_event_idx').on(t.eventId, t.order), index('albums_deleted_idx').on(t.deletedAt)])

export const photos = sqliteTable('photos', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  albumId: text('album_id').notNull(),
  studioId: text('studio_id').notNull(),
  filename: text('filename').notNull(),
  index: integer('seq').notNull(),
  capturedAt: ts('captured_at').notNull(),
  tone: json<Tone>('tone').notNull(),
  url: text('url'),
  r2Key: text('r2_key'),
  /** `failed`: the processor couldn't read the file (or gave up after MAX_PROCESS_ATTEMPTS). */
  status: text('status', { enum: ['ready', 'processing', 'failed'] }).notNull().default('processing'),
  hidden: bool('hidden').notNull().default(false),
  favourites: integer('favourites').notNull().default(0),
  downloads: integer('downloads').notNull().default(0),
  /** Denormalised copy of `faces` rows for single-read photo payloads. */
  faces: json<{ personId: string; box: [number, number, number, number] }[]>('faces').notNull().default(sql`'[]'`),
  exif: json<Exif>('exif').notNull(),
  uploadedBy: text('uploaded_by').notNull(),
  source: text('source', { enum: ['web', 'camera', 'drive', 'guest', 'desktop'] }).notNull().default('web'),
  quality: text('quality', { enum: ['web', 'original'] }).notNull().default('web'),
  createdAt: ts('created_at').notNull(),
  reviewStatus: text('review_status', { enum: ['pending', 'approved', 'rejected'] }),
  enhancedFrom: text('enhanced_from'),
  views: integer('views').notNull().default(0),
  rotation: integer('rotation').notNull().default(0),
  /** When face detection last finished for this photo (null = not scanned yet). */
  facesIndexedAt: ts('faces_indexed_at'),
  deletedAt: ts('deleted_at'),
  /**
   * Set on copies made by POST /photos/copy (e.g. "Make an album from these" picks albums): the id of the photo
   * it was copied from. Copies share the original file and are never counted a second time in the event's
   * photoCount/quota (see recountStatements) — never exposed in the API's Photo shape, like r2Key.
   */
  copiedFrom: text('copied_from'),
  /**
   * A 2048 px JPEG of this photo is stored next to the original (…/renditions/2048.jpg): made by the studio's
   * browser at upload (PUT /photos/{id}/web) or by the processor. Galleries show it instead of the original.
   */
  webCopy: bool('web_copy').notNull().default(false),
  /**
   * `drive`: the full-size file lives in the studio's Google Drive (`driveFileId`), not in R2. `r2Key` still names
   * where it would be, so the web copy (…/renditions/2048.jpg, in R2) and media signatures work the same.
   */
  storage: text('storage', { enum: ['r2', 'drive'] }).notNull().default('r2'),
  /** The Drive file: the original for `storage: drive`, the source of an import for `source: drive`. */
  driveFileId: text('drive_file_id'),
  /**
   * Imported from Google Drive under the studio's Studio AutoPilot plan (`studios.saCover*`): counted against that
   * plan's photos while it is kept, never against Frameline's own quota (`photosUsed`).
   */
  covered: bool('covered').notNull().default(false),
}, (t) => [
  index('photos_drive_file_idx').on(t.eventId, t.driveFileId),
  index('photos_deleted_idx').on(t.deletedAt),
  index('photos_r2key_idx').on(t.r2Key),
  index('photos_event_capture_idx').on(t.eventId, t.capturedAt, t.id),
  index('photos_album_capture_idx').on(t.albumId, t.capturedAt, t.id),
  index('photos_album_name_idx').on(t.albumId, t.filename, t.id),
  index('photos_album_seq_idx').on(t.albumId, t.index, t.id),
  index('photos_event_status_idx').on(t.eventId, t.status),
  // Picks albums' copies are found by the photo they were copied from (deleting, hiding, counting).
  index('photos_copied_from_idx').on(t.copiedFrom),
])

export const people = sqliteTable('people', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name'),
  photoCount: integer('photo_count').notNull().default(0),
  tone: json<Tone>('tone').notNull(),
  createdAt: ts('created_at').notNull(),
  /** Their average face: the sum of their faces' embeddings, Float32 as base64 (services/face-groups.ts). Never sent out. */
  faceSum: text('face_sum'),
}, (t) => [index('people_event_idx').on(t.eventId)])

export const faces = sqliteTable('faces', {
  id: text('id').primaryKey(),
  photoId: text('photo_id').notNull().references(() => photos.id, { onDelete: 'cascade' }),
  eventId: text('event_id').notNull(),
  personId: text('person_id'),
  box: json<[number, number, number, number]>('box').notNull(),
  /** Id of the vector in Vectorize (namespace = event id). */
  vectorId: text('vector_id'),
}, (t) => [index('faces_person_idx').on(t.personId, t.photoId), index('faces_photo_idx').on(t.photoId)])

export const films = sqliteTable('films', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  createdAt: ts('created_at').notNull(),
}, (t) => [index('films_event_idx').on(t.eventId)])

export const uploads = sqliteTable('uploads', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  albumId: text('album_id').notNull(),
  userId: text('user_id').notNull(),
  quality: text('quality', { enum: ['web', 'original'] }).notNull(),
  /** `drive`: originals go straight to the studio's Google Drive (resumable upload sessions), web copies to R2. */
  mode: text('mode', { enum: ['s3', 'proxy', 'drive'] }).notNull(),
  files: json<UploadFileRecord[]>('files').notNull(),
  options: json<UploadSessionOptions>('options'),
  status: text('status', { enum: ['pending', 'completed', 'aborted'] }).notNull().default('pending'),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
})

export interface UploadSessionOptions { source?: 'web' | 'camera' | 'drive' | 'guest' | 'desktop'; uploadedBy?: string; watermark?: boolean; fast?: boolean
  /** Counted against the studio's Studio AutoPilot plan, not Frameline's own (services/sa-cover.ts). */
  covered?: boolean }

export interface UploadFileRecord {
  photoId: string
  filename: string
  size: number
  contentType: string
  key: string | null
  multipartId: string | null
  partSize: number
  partCount: number
  width?: number
  height?: number
  capturedAt?: string
  url?: string
  /** Drive uploads: the album folder the file must land in. */
  driveParentId?: string
}

// ── Guests ──────────────────────────────────────────────────────────────────
export const guests = sqliteTable('guests', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  email: text('email').notNull().default(''),
  phone: text('phone').notNull().default(''),
  role: text('role', { enum: ['guest', 'host', 'client'] }).notNull().default('guest'),
  favourites: json<string[]>('favourites').notNull().default(sql`'[]'`),
  lastActive: ts('last_active').notNull(),
  registeredAt: ts('registered_at').notNull(),
  removedAt: ts('removed_at'),
}, (t) => [index('guests_event_idx').on(t.eventId, t.lastActive)])

export const accessRequests = sqliteTable('access_requests', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  email: text('email').notNull(),
  note: text('note').notNull().default(''),
  status: text('status', { enum: ['pending', 'approved', 'declined'] }).notNull().default('pending'),
  createdAt: ts('created_at').notNull(),
  resolvedAt: ts('resolved_at'),
  resolvedBy: text('resolved_by'),
  /** Guest row created by approving (removed again by reopen). */
  guestId: text('guest_id'),
}, (t) => [index('access_event_idx').on(t.eventId, t.status)])

// ── Business ────────────────────────────────────────────────────────────────
export const activity = sqliteTable('activity', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  kind: text('kind', { enum: ['face', 'order', 'camera', 'guest-upload', 'registration', 'enquiry'] }).notNull(),
  title: text('title').notNull(),
  detail: text('detail').notNull().default(''),
  at: ts('at').notNull(),
}, (t) => [index('activity_studio_idx').on(t.studioId, t.at)])

export const orders = sqliteTable('orders', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  number: integer('number').notNull(),
  buyer: text('buyer').notNull(),
  eventId: text('event_id').notNull(),
  eventName: text('event_name').notNull(),
  items: text('items').notNull(),
  paidPaise: integer('paid_paise').notNull(),
  currency: text('currency', { enum: ['INR', 'USD'] }).notNull().default('INR'),
  sharePaise: integer('share_paise').notNull(),
  status: text('status', { enum: ['paid', 'printing', 'refunded', 'pending', 'paid-direct'] }).notNull(),
  providerRef: text('provider_ref'),
  photoIds: json<string[]>('photo_ids'),
  buyerEmail: text('buyer_email'),
  method: text('method', { enum: ['upi', 'card', 'netbanking', 'international'] }),
  guestId: text('guest_id'),
  shipping: json<ShippingAddress>('shipping'),
  remindedAt: ts('reminded_at'),
  reminderCount: integer('reminder_count').notNull().default(0),
  refundedAt: ts('refunded_at'),
  refundReason: text('refund_reason'),
  trackingNumber: text('tracking_number'),
  linkSentAt: ts('link_sent_at'),
  at: ts('at').notNull(),
}, (t) => [index('orders_studio_idx').on(t.studioId, t.at), uniqueIndex('orders_number_uq').on(t.studioId, t.number)])

export const ledgerEntries = sqliteTable('ledger_entries', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  at: ts('at').notNull(),
  description: text('description').notNull(),
  type: text('type', { enum: ['sale', 'payout', 'refund', 'renewal-markup', 'credits-used', 'credits-added'] }).notNull(),
  amountPaise: integer('amount_paise').notNull(),
  balancePaise: integer('balance_paise').notNull(),
}, (t) => [index('ledger_studio_idx').on(t.studioId, t.at)])

export const prices = sqliteTable('prices', {
  studioId: text('studio_id').notNull(),
  id: text('id').notNull(),
  label: text('label').notNull(),
  detail: text('detail').notNull(),
  pricePaise: integer('price_paise').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.studioId, t.id] })])

// ── Tools ───────────────────────────────────────────────────────────────────
export const cameras = sqliteTable('cameras', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  label: text('label').notNull(),
  eventId: text('event_id').notNull(),
  albumId: text('album_id').notNull(),
  mode: text('mode', { enum: ['live-2k', 'review-first', 'originals'] }).notNull(),
  ftpUser: text('ftp_user').notNull(),
  status: text('status', { enum: ['receiving', 'idle', 'offline'] }).notNull().default('offline'),
  today: integer('today').notNull().default(0),
  lastFile: text('last_file'),
  createdAt: ts('created_at').notNull(),
  passwordHash: text('password_hash'),
  lastUploadAt: ts('last_upload_at'),
}, (t) => [index('cameras_studio_idx').on(t.studioId), uniqueIndex('cameras_ftp_uq').on(t.ftpUser)])

export const smartQrs = sqliteTable('smart_qrs', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  eventId: text('event_id').notNull(),
  target: text('target', { enum: ['web', 'app', 'smart'] }).notNull().default('web'),
  scans: integer('scans').notNull().default(0),
  color: text('color').notNull().default('#1B1712'),
  createdAt: ts('created_at').notNull(),
  scheduledEventId: text('scheduled_event_id'),
  scheduledAt: ts('scheduled_at'),
  dotStyle: text('dot_style', { enum: ['square', 'rounded', 'dots'] }),
  logoUrl: text('logo_url'),
  deletedAt: ts('deleted_at'),
}, (t) => [uniqueIndex('qrs_slug_global_uq').on(t.slug)])

export const broadcasts = sqliteTable('broadcasts', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  audience: text('audience').notNull(),
  sentAt: ts('sent_at'),
  scheduledAt: ts('scheduled_at'),
  openRate: real('open_rate'),
  createdAt: ts('created_at').notNull(),
  imageUrl: text('image_url'),
  cancelledAt: ts('cancelled_at'),
  deletedAt: ts('deleted_at'),
}, (t) => [index('broadcasts_studio_idx').on(t.studioId, t.createdAt)])

export const tickets = sqliteTable('tickets', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  subject: text('subject').notNull(),
  eventId: text('event_id'),
  platform: text('platform', { enum: ['web-gallery', 'app', 'admin', 'desktop'] }).notNull(),
  status: text('status', { enum: ['open', 'answered', 'waiting', 'closed'] }).notNull().default('open'),
  createdBy: text('created_by'),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
  // Support desk (services/support-ai.ts, services/support-desk.ts):
  /** How-to, bug, billing, account or feature, as the assistant read it. */
  category: text('category', { enum: ['how-to', 'bug', 'billing', 'account', 'feature', 'other'] }),
  urgency: text('urgency', { enum: ['low', 'normal', 'high'] }),
  /** pending: the assistant still has to answer the last message; done: it did; human: handed over to Book a call; off: no assistant. */
  aiState: text('ai_state', { enum: ['pending', 'done', 'human', 'off'] }).notNull().default('pending'),
  /** The assistant's summary of the problem, kept with the request, never shown to the studio. */
  summary: text('summary'),
  /** When it was handed over to Book a call, and when it was resolved. */
  escalatedAt: ts('escalated_at'),
  resolvedAt: ts('resolved_at'),
}, (t) => [index('tickets_studio_idx').on(t.studioId, t.updatedAt), index('tickets_ai_idx').on(t.aiState, t.updatedAt)])

export const ticketMessages = sqliteTable('ticket_messages', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }),
  /** me: the studio; assistant: the AI's answer; support: a person on our team (from the Sheet). */
  from: text('sender', { enum: ['me', 'support', 'assistant'] }).notNull(),
  body: text('body').notNull(),
  at: ts('at').notNull(),
}, (t) => [index('ticket_messages_idx').on(t.ticketId, t.at)])

export const watermarks = sqliteTable('watermarks', {
  studioId: text('studio_id').primaryKey(),
  settings: json<WatermarkSettings>('settings').notNull(),
  updatedAt: ts('updated_at').notNull(),
})

export const websites = sqliteTable('websites', {
  studioId: text('studio_id').primaryKey(),
  published: bool('published').notNull().default(false),
  template: text('template', { enum: ['classic', 'editorial', 'minimal', 'bold', 'showcase', 'portfolio'] }).notNull().default('editorial'),
  headline: text('headline').notNull().default(''),
  sections: json<WebsiteSection[]>('sections').notNull(),
  customDomain: text('custom_domain'),
  updatedAt: ts('updated_at').notNull(),
})

export const enquiries = sqliteTable('enquiries', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  email: text('email').notNull().default(''),
  message: text('message').notNull(),
  source: text('source').notNull(),
  note: text('note'),
  at: ts('at').notNull(),
  status: text('status', { enum: ['new', 'replied'] }).notNull().default('new'),
  eventId: text('event_id'),
}, (t) => [index('enquiries_studio_idx').on(t.studioId, t.at)])

// ── Platform ────────────────────────────────────────────────────────────────
export const idempotencyKeys = sqliteTable('idempotency_keys', {
  /** `${userOrIp}:${method}:${path}:${key}` */
  scopeKey: text('scope_key').primaryKey(),
  requestHash: text('request_hash').notNull(),
  state: text('state', { enum: ['in_progress', 'done'] }).notNull(),
  statusCode: integer('status_code'),
  responseBody: text('response_body'),
  responseType: text('response_type'),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
}, (t) => [index('idem_expires_idx').on(t.expiresAt)])

export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(),
  studioId: text('studio_id'),
  userId: text('user_id'),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  meta: json<Record<string, unknown>>('meta'),
  ip: text('ip'),
  requestId: text('request_id'),
  at: ts('at').notNull(),
}, (t) => [index('audit_studio_idx').on(t.studioId, t.at)])

// ── Added in 0001 ───────────────────────────────────────────────────────────
export const purchases = sqliteTable('purchases', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  at: ts('at').notNull(),
  description: text('description').notNull(),
  kind: text('kind', { enum: ['plan', 'pack', 'credits', 'renewal', 'enhance', 'coupon'] }).notNull(),
  amountPaise: integer('amount_paise').notNull(),
  method: text('method', { enum: ['card', 'upi', 'credits', 'coupon'] }).notNull(),
  invoiceNumber: text('invoice_number').notNull(),
}, (t) => [index('purchases_studio_idx').on(t.studioId, t.at)])

export const zipRequests = sqliteTable('zip_requests', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  albumId: text('album_id'),
  photoIds: json<string[]>('photo_ids'),
  email: text('email').notNull(),
  photoCount: integer('photo_count').notNull(),
  status: text('status', { enum: ['queued', 'ready', 'failed'] }).notNull().default('queued'),
  requestedAt: ts('requested_at').notNull(),
  readyAt: ts('ready_at'),
  url: text('url'),
  /** The guest who asked for it (a guest-facing ZIP); null for a studio-initiated export from admin. */
  guestId: text('guest_id'),
  /** Who asked: a studio export holds originals as they are; a guest ZIP follows the gallery's download rules. */
  requestedBy: text('requested_by', { enum: ['studio', 'guest'] }).notNull().default('guest'),
}, (t) => [index('zips_event_idx').on(t.eventId, t.requestedAt)])

/** One row per photo actually downloaded (single click, or one per photo when a ZIP is generated) — the source of
 * truth other download counts read from (getEventStats' `downloads`, the Guests tab stat). */
export const downloadEvents = sqliteTable('download_events', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  photoId: text('photo_id').notNull(),
  /** Null when the download wasn't tied to a signed-up guest (anonymous or PIN-only access). */
  guestId: text('guest_id'),
  kind: text('kind', { enum: ['single', 'zip'] }).notNull(),
  filename: text('filename').notNull(),
  createdAt: ts('created_at').notNull(),
}, (t) => [index('download_events_event_idx').on(t.eventId, t.createdAt)])

export const cameraUploads = sqliteTable('camera_uploads', {
  id: text('id').primaryKey(),
  cameraId: text('camera_id').notNull().references(() => cameras.id, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  at: ts('at').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  status: text('status', { enum: ['uploaded', 'failed', 'skipped'] }).notNull(),
  photoId: text('photo_id'),
  error: text('error'),
}, (t) => [index('camera_uploads_idx').on(t.cameraId, t.at)])

export const usageReports = sqliteTable('usage_reports', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  status: text('status', { enum: ['processing', 'ready'] }).notNull(),
  requestedAt: ts('requested_at').notNull(),
  readyAt: ts('ready_at'),
  csv: text('csv'),
}, (t) => [index('usage_reports_idx').on(t.studioId, t.requestedAt)])

export const guestLinks = sqliteTable('guest_links', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  payload: json<GuestLinkPayload>('payload').notNull(),
  createdBy: text('created_by'),
  createdAt: ts('created_at').notNull(),
})

export const studioFollows = sqliteTable('studio_follows', {
  studioId: text('studio_id').notNull(),
  followerKey: text('follower_key').notNull(),
  at: ts('at').notNull(),
}, (t) => [primaryKey({ columns: [t.studioId, t.followerKey] }), index('follows_key_idx').on(t.followerKey)])

export const renewalLinks = sqliteTable('renewal_links', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  pricePaise: integer('price_paise').notNull(),
  createdAt: ts('created_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  paidAt: ts('paid_at'),
})

// ── Added in 0002 ───────────────────────────────────────────────────────────
export const assets = sqliteTable('assets', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  kind: text('kind').notNull(),
  key: text('key').notNull(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  fileName: text('file_name').notNull(),
  createdBy: text('created_by'),
  createdAt: ts('created_at').notNull(),
}, (t) => [index('assets_studio_idx').on(t.studioId, t.kind)])

/** "Download all" uses per guest identity per event. */
export const downloadUses = sqliteTable('download_uses', {
  eventId: text('event_id').notNull(),
  guestKey: text('guest_key').notNull(),
  count: integer('count').notNull().default(0),
  updatedAt: ts('updated_at').notNull(),
}, (t) => [primaryKey({ columns: [t.eventId, t.guestKey] })])

/** Galleries a guest identity (device id or guest id) has opened. */
export const guestGalleries = sqliteTable('guest_galleries', {
  guestKey: text('guest_key').notNull(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  lastOpenedAt: ts('last_opened_at').notNull(),
}, (t) => [primaryKey({ columns: [t.guestKey, t.eventId] }), index('guest_galleries_key_idx').on(t.guestKey, t.lastOpenedAt)])

// ── Added in 0004 (contract v5) ─────────────────────────────────────────────
/** Per-event daily counters behind studio stats (visits, downloads, face searches, photo views). */
export const eventDailyStats = sqliteTable('event_daily_stats', {
  eventId: text('event_id').notNull(),
  day: text('day').notNull(),
  studioId: text('studio_id').notNull(),
  visits: integer('visits').notNull().default(0),
  downloads: integer('downloads').notNull().default(0),
  faceSearches: integer('face_searches').notNull().default(0),
  photoViews: integer('photo_views').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.eventId, t.day] }), index('daily_stats_studio_idx').on(t.studioId, t.day)])

/** "Notify me" requests on galleries without photos yet. */
export const notifyRequests = sqliteTable('notify_requests', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  studioId: text('studio_id').notNull(),
  phone: text('phone').notNull(),
  createdAt: ts('created_at').notNull(),
  notifiedAt: ts('notified_at'),
  cancelledAt: ts('cancelled_at'),
}, (t) => [uniqueIndex('notify_event_phone_uq').on(t.eventId, t.phone), index('notify_pending_idx').on(t.notifiedAt, t.cancelledAt)])

// ── Google Drive (docs/GOOGLE_DRIVE_PLAN.md) ────────────────────────────────
/** A studio's connected Google Drive: one per studio, scope drive.file only. The refresh token is AES-GCM sealed. */
export const driveConnections = sqliteTable('drive_connections', {
  studioId: text('studio_id').primaryKey().references(() => studios.id, { onDelete: 'cascade' }),
  googleSub: text('google_sub').notNull(),
  email: text('email').notNull(),
  refreshTokenEnc: text('refresh_token_enc').notNull(),
  scope: text('scope').notNull(),
  /** The "Frameline" folder in their Drive, made on first use. */
  rootFolderId: text('root_folder_id'),
  /** `revoked`: Google refused the token (access removed, password changed); the studio must reconnect. */
  status: text('status', { enum: ['ok', 'revoked'] }).notNull().default('ok'),
  /** New events keep their originals in Drive. */
  defaultForNewEvents: bool('default_for_new_events').notNull().default(false),
  /** Drive files of this studio's photos found missing by the daily check (0 = all there). */
  missingFiles: integer('missing_files').notNull().default(0),
  checkedAt: ts('checked_at'),
  connectedBy: text('connected_by').notNull(),
  connectedAt: ts('connected_at').notNull(),
})

/** An import of picked Drive files into an event. Items are copied by the photo queue (`drive-import` jobs). */
export const driveImports = sqliteTable('drive_imports', {
  id: text('id').primaryKey(),
  studioId: text('studio_id').notNull(),
  eventId: text('event_id').notNull().references(() => events.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  name: text('name').notNull(),
  quality: text('quality', { enum: ['web', 'original'] }).notNull(),
  watermark: bool('watermark').notNull().default(false),
  status: text('status', { enum: ['running', 'done', 'failed', 'cancelled'] }).notNull().default('running'),
  total: integer('total').notNull(),
  done: integer('done').notNull().default(0),
  skipped: integer('skipped').notNull().default(0),
  failed: integer('failed').notNull().default(0),
  albumsCreated: integer('albums_created').notNull().default(0),
  error: text('error'),
  createdAt: ts('created_at').notNull(),
  finishedAt: ts('finished_at'),
  /** Started while the studio's Studio AutoPilot plan covered Drive imports: its photos are `covered`. */
  covered: bool('covered').notNull().default(false),
}, (t) => [index('drive_imports_event_idx').on(t.eventId, t.createdAt)])

export const driveImportItems = sqliteTable('drive_import_items', {
  id: text('id').primaryKey(),
  importId: text('import_id').notNull().references(() => driveImports.id, { onDelete: 'cascade' }),
  fileId: text('file_id').notNull(),
  name: text('name').notNull(),
  size: integer('size').notNull(),
  mimeType: text('mime_type').notNull(),
  albumId: text('album_id').notNull(),
  status: text('status', { enum: ['waiting', 'done', 'skipped', 'failed'] }).notNull().default('waiting'),
  photoId: text('photo_id'),
  error: text('error'),
}, (t) => [index('drive_import_items_import_idx').on(t.importId, t.status)])

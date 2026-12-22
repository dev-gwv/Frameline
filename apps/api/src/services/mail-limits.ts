import type { Env } from '../env'
import { RateLimited } from '../lib/errors'

/**
 * Every email goes out through one mailbox (about 2,000 a day on Workspace), sign-in codes included. So anything
 * that lets a person send mail to an address they typed is counted here first; otherwise one script could use up
 * the day's mail and nobody could sign in.
 */
interface MailRule { key: string; limit: number; hours: number }

async function count(env: Env, rules: MailRule[], cost: number, message: string) {
  for (const r of rules) {
    const d = await env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(`mail:${r.key}`)).hit(r.limit, r.hours * 3_600_000, cost)
    if (!d.success) throw new RateLimited(d.reset, message, 'mail_limit')
  }
}

/** ZIP emails asked for by guests, all galleries together: leaves most of the day's mail for sign-in codes. */
const GUEST_ZIPS_PER_DAY = 600

export const countGuestZipMail = (env: Env, o: { eventId: string; network: string; email: string }) => count(env, [
  { key: `zip-to:${o.email.toLowerCase()}`, limit: 6, hours: 24 },
  // Per network, not per guest: a venue's guests share one, and a guest's own id is the browser's to choose.
  { key: `zip-net:${o.network}`, limit: 30, hours: 1 },
  { key: `zip-event:${o.eventId}`, limit: 150, hours: 24 },
  { key: 'zip-guests', limit: GUEST_ZIPS_PER_DAY, hours: 24 },
], 1, 'Too many ZIPs have been emailed for now. Save the photos one by one, or try again later.')

export const countStudioZipMail = (env: Env, studioId: string) =>
  count(env, [{ key: `zip-studio:${studioId}`, limit: 60, hours: 24 }], 1, 'You’ve asked for a lot of ZIPs today. Try again tomorrow.')

/** Host and team invites a studio sends: 60 a day. */
export const countInviteMail = (env: Env, studioId: string, n: number) =>
  count(env, [{ key: `invite:${studioId}`, limit: 60, hours: 24 }], n, 'You’ve sent a lot of invites today. Try again tomorrow, or share the gallery link yourself.')

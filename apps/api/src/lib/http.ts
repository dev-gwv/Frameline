import type { Context } from 'hono'
import type { AppEnv } from '../env'

/** Client IP as seen by Cloudflare; falls back for local dev/tests. */
export function clientIp(c: Context<AppEnv>): string {
  return c.req.header('cf-connecting-ip') ?? c.req.header('x-real-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? '127.0.0.1'
}

/**
 * The client's network, for limits: an IPv4 address as it is, an IPv6 one as its /64. One home or phone owns a whole
 * /64, so counting full IPv6 addresses let anyone start a fresh allowance with every request.
 */
export function clientNet(c: Context<AppEnv>): string {
  return ipNet(clientIp(c))
}

export function ipNet(ip: string): string {
  if (!ip.includes(':') || ip.includes('.')) return ip
  const [head, tail] = ip.toLowerCase().split('::')
  const h = head.split(':').filter(Boolean)
  const t = (tail ?? '').split(':').filter(Boolean)
  const all = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
  return `${all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64`
}

/**
 * A download's Content-Disposition for any file name. Header values are bytes: a Hindi name or an emoji put in as it
 * is made the whole response throw, so the plain name is ASCII and the real one goes in filename*.
 */
export function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '')
  const encoded = encodeURIComponent(name.replace(/\p{Surrogate}/gu, '_')).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/** Runs work after the response without blocking it (falls back to awaiting outside a request). */
export function background(c: Context<AppEnv>, p: Promise<unknown>): void {
  const safe = p.catch((e) => console.error(JSON.stringify({ level: 'error', msg: 'background task failed', error: String(e), requestId: c.get('requestId') })))
  try { c.executionCtx.waitUntil(safe) } catch { void safe }
}

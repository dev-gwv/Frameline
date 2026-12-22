import { DurableObject } from 'cloudflare:workers'
import type { Env } from '../env'

export interface RateLimitDecision {
  success: boolean
  limit: number
  remaining: number
  /** Seconds until the oldest hit leaves the window (i.e. when capacity frees up). */
  reset: number
}

/**
 * Sliding-window-log limiter: one instance per (bucket, key). Durable Objects serialise calls,
 * so the check-and-increment is atomic. The log is persisted so eviction doesn't reset limits,
 * and an alarm deletes storage once the window has fully drained.
 */
export class RateLimiter extends DurableObject<Env> {
  private log: number[] | null = null

  async hit(limit: number, windowMs: number, cost = 1): Promise<RateLimitDecision> {
    const now = Date.now()
    const log = (this.log ??= (await this.ctx.storage.get<number[]>('log')) ?? []).filter((t) => t > now - windowMs)
    this.log = log
    if (log.length + cost > limit) {
      const reset = Math.max(1, Math.ceil(((log[0] ?? now) + windowMs - now) / 1000))
      return { success: false, limit, remaining: Math.max(0, limit - log.length), reset }
    }
    for (let i = 0; i < cost; i++) log.push(now)
    await this.ctx.storage.put({ log, windowMs })
    const alarm = await this.ctx.storage.getAlarm()
    if (alarm === null) await this.ctx.storage.setAlarm(now + windowMs + 1000)
    return { success: true, limit, remaining: limit - log.length, reset: Math.max(1, Math.ceil((log[0] + windowMs - now) / 1000)) }
  }

  /** Reports whether one more hit would be allowed, without recording it. */
  async peek(limit: number, windowMs: number): Promise<RateLimitDecision> {
    const now = Date.now()
    const log = (this.log ??= (await this.ctx.storage.get<number[]>('log')) ?? []).filter((t) => t > now - windowMs)
    const reset = log.length ? Math.max(1, Math.ceil((log[0] + windowMs - now) / 1000)) : 0
    return { success: log.length < limit, limit, remaining: Math.max(0, limit - log.length), reset }
  }

  /** Takes back the newest hit: a try that turned out fine (a correct PIN) shouldn't count against the caller. */
  async forgive(): Promise<void> {
    const log = (this.log ??= (await this.ctx.storage.get<number[]>('log')) ?? [])
    if (!log.length) return
    log.pop()
    await this.ctx.storage.put('log', log)
  }

  /** Clears the window (used by tests and support tooling). */
  async reset(): Promise<void> {
    this.log = []
    await this.ctx.storage.deleteAll()
  }

  async alarm(): Promise<void> {
    const log = this.log ?? (await this.ctx.storage.get<number[]>('log')) ?? []
    const newest = log[log.length - 1] ?? 0
    // Once the newest hit is older than the window, everything has expired (a day for logs from before it was kept).
    const windowMs = (await this.ctx.storage.get<number>('windowMs')) ?? 86_400_000
    if (log.length === 0 || Date.now() - newest > windowMs) {
      this.log = null
      await this.ctx.storage.deleteAll()
    } else {
      await this.ctx.storage.setAlarm(newest + windowMs + 1000)
    }
  }
}

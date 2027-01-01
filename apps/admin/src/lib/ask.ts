import { useSyncExternalStore } from 'react'
import { ApiError } from '@frameline/shared'

/**
 * The one dialog for "you can't do that here, this is what you can do" (owner, 1 Jan 2027: a dialog wherever Studio
 * AutoPilot studios meet uploads or storage). Anything may open it with `ask(...)`; `LimitDialog` in the app shell shows it.
 * - `upload`, `storage`, `guests`: need a Frameline plan (a Studio AutoPilot studio without one imports from Drive only).
 * - `drive-gallery`, `storage-gallery`: the wrong kind of gallery for these photos.
 * - `plan`: nothing covers new photos (no plan, or ended). `full`: the plan's photos are used. `drive`: connect Google Drive.
 */
export type AskKind = 'upload' | 'storage' | 'guests' | 'drive-gallery' | 'storage-gallery' | 'plan' | 'full' | 'drive'
export interface Ask { kind: AskKind; /** What the server said, when it has the numbers. */ detail?: string }

let current: Ask | null = null
const listeners = new Set<() => void>()
const put = (a: Ask | null) => { current = a; listeners.forEach((l) => l()) }

export const ask = (kind: AskKind, detail?: string) => put({ kind, detail })
export const closeAsk = () => put(null)
export const useAsk = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => current)

const BY_CODE: Record<string, AskKind> = {
  storage_plan: 'storage', drive_gallery: 'drive-gallery', storage_gallery: 'storage-gallery',
  cover_none: 'plan', plan_expired: 'plan', cover_full: 'full', quota_exceeded: 'full', event_limit_reached: 'full',
  drive_not_connected: 'drive', drive_revoked: 'drive',
}
/** Opens the dialog for a refusal the person can do something about. False: show the error the usual way. */
export function askForError(err: unknown): boolean {
  const kind = err instanceof ApiError ? BY_CODE[err.code] : undefined
  if (!kind) return false
  // The server's own words where they carry numbers or dates; the dialog's otherwise.
  ask(kind, kind === 'plan' || kind === 'full' ? (err as ApiError).detail : undefined)
  return true
}

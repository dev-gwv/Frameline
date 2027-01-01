import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CheckCircle2, ChevronDown, ChevronUp, Pause, Play, RotateCcw, WifiOff, X } from 'lucide-react'
import { ApiError, fmt, type ID, type UploadFile, type UploadOptions } from '@frameline/shared'
import { Button, Meter, cn, useToast } from '@frameline/ui'
import { errorMessage, useApi } from '../lib/api'
import { askForError } from '../lib/ask'

/**
 * Global upload queue. Uploads keep running while the photographer moves around the app; the dock
 * (bottom-right; above the tab bar on phones) shows progress everywhere.
 *
 * - Offline: the queue pauses by itself ("Paused: you're offline") and resumes on the browser's `online` event.
 * - One bad file is set aside and the rest carry on; the finished job names it and offers to try it again.
 * - An answer that holds for every file (event full, no access) stops the job with the reason and a Retry button.
 * - `useEventUploads(eventId)` gives a page the jobs for one event (the Photos tab's uploading strip).
 */
export type UploadJobState = 'running' | 'paused' | 'offline' | 'stopped' | 'done'
export interface UploadJob {
  id: string; eventId: ID; albumId: ID; albumName: string
  total: number; done: number
  /** @deprecated use `state === 'paused'` */
  paused: boolean
  state: UploadJobState
  startedAt: number
  /** Total bytes of the job's files. */
  bytes: number
  /** Names of files that wouldn't upload; the rest carried on. */
  failed: string[]
  /** Why it stopped (state 'stopped'). */
  error?: string
}
interface UploadCtx {
  jobs: UploadJob[]
  online: boolean
  start: (args: { eventId: ID; albumId: ID; albumName: string; files: UploadFile[] } & UploadOptions) => void
  togglePause: (id: string) => void
  retry: (id: string) => void
  dismiss: (id: string) => void
}
const Ctx = createContext<UploadCtx | null>(null)

// A batch becomes real photos (status 'processing', queued for AI) only once ALL its files finish uploading --
// this is also the most a page refresh/close can lose mid-upload, since the browser forgets picked files on
// reload regardless of anything we do. Smaller batches mean more start/complete round trips (each is a small
// JSON call, not the photo bytes themselves) in exchange for a smaller loss window. 2 was too few: uploads into a
// studio's Drive waited ~6 s a photo on the round trips (23 Dec). So a round is at least 4 photos, and more
// (to 10) while they are small: up to about 60 MB is on its way at a time.
const BATCH = 4, BATCH_MOST = 10, BATCH_BYTES = 60e6
function nextRound(files: UploadFile[], from: number): UploadFile[] {
  let n = 0
  for (let bytes = 0; n < BATCH_MOST && from + n < files.length; n++) {
    bytes += files[from + n].size
    if (n >= BATCH && bytes > BATCH_BYTES) break
  }
  return files.slice(from, from + n)
}
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false
const networkError = (e: unknown) => isOffline() || (e instanceof ApiError && e.code !== 'file_unreadable' && (e.status === 0 || e.code === 'network_error')) || e instanceof TypeError

/** The answer is about this one file (unreadable, not a photo, too big), not about the whole upload. */
const aboutThisFile = (e: unknown) => !(e instanceof ApiError) || e.code === 'file_unreadable' || [400, 413, 415, 422].includes(e.status)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function UploadProvider({ children }: { children: ReactNode }) {
  const api = useApi()
  const toast = useToast()
  const [jobs, setJobs] = useState<UploadJob[]>([])
  const [online, setOnline] = useState(!isOffline())
  const work = useRef(new Map<string, { files: UploadFile[]; opts: UploadOptions; next: number; paused: boolean; running: boolean; failed: UploadFile[] }>())
  const onlineRef = useRef(online)
  const jobsRef = useRef(jobs)
  jobsRef.current = jobs

  const patch = useCallback((id: string, p: Partial<UploadJob>) => setJobs((js) => js.map((j) => (j.id === id ? { ...j, ...p, paused: (p.state ?? j.state) === 'paused' } : j))), [])

  const run = useCallback(async (id: string) => {
    const w = work.current.get(id)
    if (!w || w.running) return
    w.running = true
    try {
      const job = () => jobsRef.current.find((j) => j.id === id)
      while (w.next < w.files.length) {
        if (w.paused) { patch(id, { state: 'paused' }); return }
        if (!onlineRef.current) { patch(id, { state: 'offline' }); return }
        const j = job()
        if (!j) return
        const batch = nextRound(w.files, w.next)
        try {
          for (let tries = 0; ; tries++) {
            try { await api.uploadPhotos(j.eventId, j.albumId, batch, w.opts); break } catch (e) {
              // Asked to slow down, or the server is restarting: wait as long as it says, a few times.
              const busy = e instanceof ApiError && (e.status === 429 || e.status >= 500)
              if (busy && tries < 5 && work.current.has(id)) { await wait(Math.min(120, e.retryAfter ?? 5 * 2 ** tries) * 1000); continue }
              if (!aboutThisFile(e) || networkError(e)) throw e
              // Nothing of a batch is kept when it fails, so its files can go one at a time to find the bad one.
              for (const f of batch) {
                try { await api.uploadPhotos(j.eventId, j.albumId, [f], w.opts) } catch (one) {
                  if (!aboutThisFile(one) || networkError(one)) { w.files.splice(w.next, batch.indexOf(f)); throw one }
                  w.failed.push(f)
                }
              }
              break
            }
          }
        } catch (e) {
          if (networkError(e)) { patch(id, { state: 'offline' }); return } // resumes on `online`
          patch(id, { state: 'stopped', error: errorMessage(e) })
          if (!askForError(e)) toast.error(`Upload to ${j.albumName} stopped`, errorMessage(e))
          return
        }
        w.next = Math.min(w.files.length, w.next + batch.length)
        patch(id, { done: j.total - (w.files.length - w.next) - w.failed.length, failed: w.failed.map((f) => f.filename), state: 'running', error: undefined })
      }
      const j = job()
      patch(id, { state: 'done' })
      const added = j ? j.total - w.failed.length : 0
      if (j && w.failed.length) toast.error(`${fmt.count(w.failed.length)} of ${fmt.count(j.total)} photos didn’t upload`, 'The upload box lists them. Everything else is in.')
      else if (j) toast.success(`${fmt.count(added)} ${added === 1 ? 'photo' : 'photos'} added to ${j.albumName}`)
    } finally {
      w.running = false
    }
  }, [api, patch, toast])

  // Pause while offline; pick everything back up when the connection returns.
  useEffect(() => {
    const on = () => {
      setOnline(true); onlineRef.current = true
      for (const j of jobsRef.current) if (j.state === 'offline') { patch(j.id, { state: 'running' }); void run(j.id) }
    }
    const off = () => { setOnline(false); onlineRef.current = false }
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    // The browser says nothing when its own connection never dropped (weak Wi-Fi, our server away): try again anyway.
    const again = setInterval(() => { if (!isOffline() && jobsRef.current.some((j) => j.state === 'offline')) on() }, 15_000)
    return () => { clearInterval(again); window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [patch, run])

  // Closing the tab or refreshing forgets the picked files entirely (the browser won't let any website keep a
  // reference to them across a reload) and loses whatever's mid-upload -- warn while anything isn't finished,
  // so this only happens by choice. Chrome/Firefox/Safari ignore the custom text and show their own wording.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (jobsRef.current.some((j) => j.state !== 'done')) { e.preventDefault(); e.returnValue = '' }
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const start = useCallback<UploadCtx['start']>(({ eventId, albumId, albumName, files, ...opts }) => {
    const id = Math.random().toString(36).slice(2)
    const bytes = files.reduce((s, f) => s + f.size, 0)
    work.current.set(id, { files, opts, next: 0, paused: false, running: false, failed: [] })
    const job: UploadJob = { id, eventId, albumId, albumName, total: files.length, done: 0, failed: [], paused: false, state: onlineRef.current ? 'running' : 'offline', startedAt: Date.now(), bytes }
    jobsRef.current = [...jobsRef.current, job]
    setJobs((j) => [...j, job])
    void run(id)
  }, [run])

  const togglePause = useCallback((id: string) => {
    const w = work.current.get(id)
    if (!w) return
    w.paused = !w.paused
    if (w.paused) patch(id, { state: 'paused' })
    else { patch(id, { state: onlineRef.current ? 'running' : 'offline' }); void run(id) }
  }, [patch, run])
  const retry = useCallback((id: string) => {
    const w = work.current.get(id)
    if (w && w.failed.length && w.next >= w.files.length) {
      // Finished with some left over: the same files again.
      w.files = w.failed; w.failed = []; w.next = 0
      patch(id, { total: w.files.length, done: 0, failed: [], startedAt: Date.now(), bytes: w.files.reduce((s, f) => s + f.size, 0) })
      jobsRef.current = jobsRef.current.map((j) => (j.id === id ? { ...j, total: w.files.length } : j))
    }
    patch(id, { state: 'running', error: undefined })
    void run(id)
  }, [patch, run])
  const dismiss = useCallback((id: string) => {
    const w = work.current.get(id)
    if (w) w.paused = true
    work.current.delete(id)
    setJobs((js) => js.filter((j) => j.id !== id))
  }, [])

  const value = useMemo(() => ({ jobs, online, start, togglePause, retry, dismiss }), [jobs, online, start, togglePause, retry, dismiss])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useUploads() {
  const c = useContext(Ctx)
  if (!c) throw new Error('useUploads must be used inside <UploadProvider>')
  return c
}
/** Unfinished upload jobs for one event (for the Photos tab's "Uploading 212 of 404" strip). */
export function useEventUploads(eventId?: ID) {
  const { jobs, togglePause, retry } = useUploads()
  const list = jobs.filter((j) => j.eventId === eventId && j.state !== 'done')
  const total = list.reduce((s, j) => s + j.total, 0)
  const done = list.reduce((s, j) => s + j.done, 0)
  return { jobs: list, total, done, togglePause, retry }
}

/** Speed and time left for a running job. */
export function uploadRate(j: UploadJob) {
  const secs = Math.max(1, (Date.now() - j.startedAt) / 1000)
  const mbps = (j.bytes * (j.done / Math.max(1, j.total))) / secs / 1e6
  const minsLeft = j.done ? Math.max(1, Math.round((((j.total - j.done) / j.done) * secs) / 60)) : null
  return { mbps, minsLeft }
}

export function UploadDock() {
  const { jobs, togglePause, retry, dismiss } = useUploads()
  const [min, setMin] = useState(false)
  if (!jobs.length) return null
  const allDone = jobs.every((j) => j.state === 'done')
  return (
    <div className="fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-30 overflow-hidden rounded-card border border-line bg-surface shadow-float md:inset-x-auto md:bottom-5 md:right-5 md:w-[300px]"
      role="region" aria-label="Uploads">
      {jobs.length > 1 && (
        <div className="flex items-center justify-between border-b border-line py-1.5 pl-3.5 pr-1.5">
          <b className="text-[13px]">{allDone ? 'Uploads complete' : ((n) => `${n} upload${n === 1 ? '' : 's'} running`)(jobs.filter((j) => j.state !== 'done').length)}</b>
          <MinButton min={min} onClick={() => setMin((m) => !m)} />
        </div>
      )}
      {(!min || jobs.length === 1) && jobs.map((j) => (
        <JobRow key={j.id} job={j} single={jobs.length === 1} min={min} onMin={() => setMin((m) => !m)}
          onPause={() => togglePause(j.id)} onRetry={() => retry(j.id)} onDismiss={() => dismiss(j.id)} />
      ))}
    </div>
  )
}

function MinButton({ min, onClick }: { min: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={min ? 'Show upload details' : 'Hide upload details'} aria-expanded={!min} onClick={onClick}
      className="grid size-8 place-items-center rounded-control text-ink-2 hover:bg-sunk">{min ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
  )
}

function JobRow({ job: j, single, min, onMin, onPause, onRetry, onDismiss }: {
  job: UploadJob; single: boolean; min: boolean; onMin: () => void; onPause: () => void; onRetry: () => void; onDismiss: () => void
}) {
  const { mbps, minsLeft } = uploadRate(j)
  const title = j.state === 'done' && j.failed.length ? <span className="text-warn">{fmt.count(j.failed.length)} didn’t upload to {j.albumName}</span>
    : j.state === 'done' ? <span className="inline-flex items-center gap-1.5 text-ok"><CheckCircle2 size={15} />Added to {j.albumName}</span>
    : j.state === 'offline' ? <span className="inline-flex items-center gap-1.5 text-warn"><WifiOff size={15} />Paused: you’re offline</span>
    : j.state === 'stopped' ? <span className="text-bad">Upload to {j.albumName} stopped</span>
    : j.state === 'paused' ? `Paused: ${j.albumName}`
    : `Uploading to ${j.albumName}`
  return (
    <div className="border-t border-line px-3.5 py-3 first:border-t-0">
      <div className="flex items-center justify-between gap-2">
        <b className="min-w-0 truncate text-[13.5px]">{title}</b>
        <div className="-mr-1.5 flex shrink-0 items-center gap-1">
          {j.state === 'running' || j.state === 'paused'
            ? <Button size="sm" variant="ghost" icon={j.state === 'paused' ? <Play size={12} /> : <Pause size={12} />} onClick={onPause}>{j.state === 'paused' ? 'Resume' : 'Pause'}</Button>
            : j.state === 'stopped' || j.state === 'offline' ? <Button size="sm" icon={<RotateCcw size={12} />} onClick={onRetry}>Retry now</Button>
            : j.failed.length ? <Button size="sm" icon={<RotateCcw size={12} />} onClick={onRetry}>Try again</Button> : null}
          {j.state !== 'running' && <button type="button" aria-label={j.state === 'done' ? 'Dismiss' : 'Cancel the rest of this upload'} className="grid size-8 place-items-center rounded-control text-ink-3 hover:bg-sunk" onClick={onDismiss}><X size={14} /></button>}
          {single && j.state !== 'done' && <MinButton min={min} onClick={onMin} />}
        </div>
      </div>
      {!(single && min) && (
        <>
          <Meter value={j.done} max={j.total} className="my-2" tone={j.state === 'offline' || j.state === 'paused' ? 'muted' : j.state === 'stopped' ? 'bad' : 'gold'} label={`${j.done} of ${j.total} uploaded`} />
          {j.state === 'offline' ? (
            <p className="text-[12.5px] text-ink-2"><span className="tnum">{fmt.count(j.done)} of {fmt.count(j.total)}</span> done. Carries on by itself once you're back online — or press Retry now if you think you already are.</p>
          ) : j.state === 'stopped' ? (
            <p className="text-[12.5px] text-ink-2">{j.error} <span className="tnum">{fmt.count(j.total - j.done)}</span> photos didn’t upload yet.</p>
          ) : j.state === 'done' && j.failed.length ? (
            <p className="break-words text-[12.5px] text-ink-2">{j.failed.slice(0, 5).join(', ')}{j.failed.length > 5 ? ` and ${j.failed.length - 5} more` : ''}. Moved, damaged or not a photo we can read.{j.done > 0 && ` The other ${fmt.count(j.done)} are in.`}</p>
          ) : (
            <div className={cn('flex justify-between text-[12px] text-ink-3 tnum')}>
              <span>{fmt.count(j.done)} / {fmt.count(j.total)}</span>
              <span>{j.state === 'done' ? 'Done' : j.state === 'paused' ? 'Paused' : `${mbps.toFixed(1)} MB/s${minsLeft ? ` · about ${minsLeft} min left` : ''}`}</span>
            </div>
          )}
        </>
      )}
    </div>
  )
}

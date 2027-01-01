import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, ChevronDown, CircleSlash, Folder, HardDriveDownload, Image as ImageIcon, XCircle } from 'lucide-react'
import { SAMPLE_DRIVE, fmt, type Album, type DriveExpandResult, type DriveImport, type DriveImportInput, type PhotoEvent } from '@frameline/shared'
import { Button, Chip, EmptyState, Meter, Modal, RadioCardGroup, TabBar, Toggle, cn, useToast } from '@frameline/ui'
import { API_URL, errorMessage, useApi } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { GoogleDriveIcon, startDriveConnect } from '../../lib/drive'
import { embedded, openOutside } from '../../lib/embed'
import { confirmFirst } from '../../lib/confirm'
import { useAction, useDrive, useDriveImports } from '../../lib/queries'
import { useGalleryKind } from '../../lib/gallery-kind'
import { pickFromDrive } from './drivePicker'
import { NoPlan, useNoPlan } from './NoPlan'
import { photosLabel } from './lib'

type Tab = 'new' | 'running' | 'past'
/** Files picked one by one (not inside a picked folder) go to one album. */
const LOOSE = ''

/**
 * ?modal=import — pick folders or photos in Google's own picker, check what's inside (each folder becomes an album,
 * renameable), choose Standard or Original, import. The server copies the files; imports keep going after the
 * modal closes (Running / Past tabs). Sample data shows a stand-in picker (SAMPLE_DRIVE).
 */
export function ImportModal({ open, onOpenChange, event, albums, initialTab, albumId }: {
  open: boolean; onOpenChange: (v: boolean) => void; event: PhotoEvent; albums: Album[]
  /** `?tab=running|past` (the import strip's Details opens Running). */
  initialTab?: string | null
  /** The album being looked at: photos picked one by one go into it, not a new "From Google Drive" album. */
  albumId?: string
}) {
  const api = useApi()
  const toast = useToast()
  const { user } = useAuth()
  const drive = useDrive(open)
  const imports = useDriveImports(event.id, open)
  // A Drive gallery keeps full-size photos in Drive; so will an empty one nobody chose for (its first photos decide).
  const light = useGalleryKind(event).light || (!event.photosFrom && event.photoCount === 0)
  // Their Studio AutoPilot plan has no galleries, or ended: said before anything is picked.
  const noPlan = useNoPlan()
  const [tab, setTab] = useState<Tab>('new')
  useEffect(() => { if (open) setTab(initialTab === 'running' || initialTab === 'past' ? initialTab : 'new') }, [open, initialTab])
  const into = albums.find((a) => a.id === albumId && a.kind === 'album')
  const [picked, setPicked] = useState<DriveExpandResult | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [sample, setSample] = useState<string[] | null>(null)
  const [quality, setQuality] = useState<'web' | 'original'>('web')
  const [more, setMore] = useState(false)
  const [merge, setMerge] = useState(false)
  const [watermark, setWatermark] = useState(false)
  const [names, setNames] = useState<Record<string, string>>({})
  const regular = albums.filter((a) => a.kind === 'album')
  const running = (imports.data ?? []).filter((i) => i.status === 'running')
  const past = (imports.data ?? []).filter((i) => i.status !== 'running')
  // The import started from this window, once it has ended.
  const [startedId, setStartedId] = useState<string | null>(null)
  useEffect(() => { if (!open) setStartedId(null) }, [open])
  const finished = past.find((i) => i.id === startedId && i.status === 'done' && i.done > 0)

  /** Adds to what's already picked (Google's window holds one folder at a time). `folder`: photos picked inside it. */
  const expand = async (ids: string[], folder?: { id: string; name: string }) => {
    if (!ids.length) return
    const got = await api.expandDriveItems(ids)
    const items = folder ? got.items.map((i) => ({ ...i, folderPath: i.folderPath ?? folder.name })) : got.items
    setPicked((cur) => {
      const had = new Set(cur?.items.map((i) => i.id))
      const closed = new Map([...(cur?.closedFolders ?? []), ...got.closedFolders].map((f) => [f.id, f]))
      if (folder && got.items.length) closed.delete(folder.id)
      return { items: [...(cur?.items ?? []), ...items.filter((i) => !had.has(i.id))], closedFolders: [...closed.values()], unreadable: (cur?.unreadable ?? 0) + got.unreadable }
    })
  }
  // Google's picker is its own window on top of the page. While it shows, this dialog steps aside: an open dialog
  // makes everything outside it unclickable (the picker included) and closes on the first click outside it.
  const [inPicker, setInPicker] = useState(false)
  const choose = async (folder?: { id: string; name: string }) => {
    // Inside Studio AutoPilot: Google's picker won't run in a frame, so this window opens in a signed-in tab. Asked
    // straight away, while the click still lets Studio AutoPilot open a tab.
    if (API_URL && openOutside(`/events/${event.id}?modal=import`)) { onOpenChange(false); toast.success('Opened in a new tab', 'Pick from Google Drive there. Imports show here as they run.'); return }
    setChoosing(true)
    try {
      const cfg = await api.getDrivePicker()
      if (cfg.accessToken === 'sample') { setSample([]); return }
      setInPicker(true)
      const ids = await pickFromDrive(cfg, folder).finally(() => setInPicker(false))
      await expand(ids, folder)
    } catch (e) {
      toast.error('Couldn’t open Google Drive', errorMessage(e))
    } finally {
      setChoosing(false)
    }
  }

  // Folders → albums: "Haldi/Candids" becomes "Haldi – Candids" (two Candids folders stay apart), or "Haldi" merged.
  const groups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; target: string; count: number }>()
    for (const it of picked?.items ?? []) {
      if (!it.importable) continue
      const path = it.folderPath ?? LOOSE
      const key = path === LOOSE ? LOOSE : merge ? path.split('/')[0] : path
      const g = map.get(key) ?? { key, label: key === LOOSE ? 'Photos you picked' : key, target: key === LOOSE ? into?.name ?? 'From Google Drive' : key.split('/').join(' – ').slice(0, 120), count: 0 }
      g.count++
      map.set(key, g)
    }
    return [...map.values()].map((g) => {
      const name = (names[g.key] ?? g.target).trim() || g.target
      const existing = regular.find((a) => a.name.toLowerCase() === name.toLowerCase())
      return { ...g, target: existing?.name ?? name, albumId: existing?.id }
    })
  }, [picked, merge, names, regular, into])
  const skipped = (picked?.items ?? []).filter((i) => !i.importable)
  const reasons = [...skipped.reduce((m, i) => m.set(i.reason ?? 'Not a photo', (m.get(i.reason ?? 'Not a photo') ?? 0) + 1), new Map<string, number>())]
  const toImport = groups.reduce((n, g) => n + g.count, 0)
  const over = event.photoCount + toImport - event.photoLimit

  const begin = useAction(async () => {
    const byKey = new Map(groups.map((g) => [g.key, g]))
    const items: DriveImportInput['items'] = (picked?.items ?? []).filter((i) => i.importable).map((i) => {
      const path = i.folderPath ?? LOOSE
      const g = byKey.get(path === LOOSE ? LOOSE : merge ? path.split('/')[0] : path)!
      return { fileId: i.id, name: i.name, size: i.size, mimeType: i.mimeType, ...(g.albumId ? { albumId: g.albumId } : { albumName: g.target }) }
    })
    const first = groups[0]?.label ?? 'Google Drive'
    return api.startDriveImport(event.id, { name: groups.length > 1 ? `${first} and ${groups.length - 1} more` : first, quality, watermark, items })
  }, {
    error: 'Couldn’t start the import',
    onSuccess: (j) => { setPicked(null); setNames({}); setStartedId(j.id); setTab('running') },
  })
  const askStop = async (j: DriveImport) => {
    if (await confirmFirst({ title: 'Stop this import?', body: `${fmt.count(j.done)} of ${photosLabel(j.total)} are in and stay in the gallery. The rest won’t come in, but you can import them again later.`, confirmLabel: 'Stop import', danger: true })) stop.mutate(j.id)
  }
  /** Closing with photos picked and not imported loses the picks: asked first. */
  const shut = async (v: boolean) => {
    if (!v && picked && toImport > 0 && !begin.isPending) {
      if (!(await confirmFirst({ title: 'Close without importing?', body: `You picked ${photosLabel(toImport)} that haven’t been imported yet.`, confirmLabel: 'Close', danger: true }))) return
      setPicked(null); setNames({})
    }
    onOpenChange(v)
  }
  const stop = useAction((id: string) => api.cancelDriveImport(id), { success: 'Import stopped', error: 'Couldn’t stop the import' })

  const d = drive.data
  const notReady = d && (!d.connected || d.status === 'revoked')
  const owner = !user || user.role === 'owner'
  const [connecting, setConnecting] = useState(false)
  const connect = async () => {
    setConnecting(true)
    try {
      // Google sends the studio back to Settings, which returns them to this window.
      if (await startDriveConnect(() => api.connectDrive(), `/events/${event.id}?modal=import`)) { await drive.refetch(); toast.success('Google Drive connected') }
      else if (embedded) toast.success('Opened in a new tab', 'Connect Google Drive there, then pick your photos.')
    } catch (e) {
      toast.error('Couldn’t start connecting', errorMessage(e))
    } finally {
      setConnecting(false)
    }
  }
  return (
    <Modal open={open && !inPicker} onOpenChange={(v) => void shut(v)} title="Import from Google Drive" width={620}
      footer={tab === 'new' && picked ? <>
        <Button variant="ghost" onClick={() => { setPicked(null); setNames({}) }}>Start again</Button>
        <Button loading={choosing} onClick={() => void choose()}>Add more photos</Button>
        <Button variant="primary" loading={begin.isPending} disabled={toImport <= 0 || over > 0} onClick={() => begin.mutate(undefined)}>Import {photosLabel(toImport)}</Button>
      </> : undefined}>
      <TabBar<Tab> value={tab} onChange={setTab} className="-mt-1" tabs={[
        { value: 'new', label: 'New import' },
        { value: 'running', label: 'Running', count: running.length || undefined },
        { value: 'past', label: 'Past' },
      ]} />

      {tab === 'new' && noPlan && <NoPlan />}

      {tab === 'new' && !noPlan && notReady && (
        <EmptyState icon={<GoogleDriveIcon size={26} />}
          title={d.status === 'revoked' ? 'Reconnect Google Drive' : 'Connect Google Drive first'}
          body={owner ? 'It takes a minute: Google asks you to allow it, then you come back here. Frameline only sees the files you pick.' : 'Ask the studio owner to connect it in Settings → Google Drive.'}
          action={owner ? <Button variant="primary" loading={connecting} onClick={() => void connect()}>{d.status === 'revoked' ? 'Reconnect Google Drive' : 'Connect Google Drive'}</Button> : undefined} />
      )}

      {tab === 'new' && !noPlan && !notReady && !picked && sample === null && (
        <div className="flex flex-col items-center gap-3 rounded-[10px] border border-dashed border-line-2 px-4 py-8 text-center">
          <GoogleDriveIcon size={30} />
          <div>
            <b className="block text-[14px]">Pick folders or photos in your Drive</b>
            <span className="text-[12.5px] text-ink-2">
              Each folder becomes an album. You can rename them before importing.
              {' '}Selecting a whole folder of photos? Click one photo, press the End key until you reach the last one, then Ctrl+A: Google loads 50 at a time and only selects what it has loaded.
              {into && <> Photos you pick one by one go into <b className="text-ink">{into.name}</b>.</>}
            </span>
          </div>
          <Button variant="primary" loading={choosing || drive.isLoading} onClick={() => void choose()}>Choose from Google Drive</Button>
        </div>
      )}

      {tab === 'new' && sample !== null && (
        <div className="flex flex-col gap-2 rounded-[10px] border border-line px-3.5 py-3">
          <b className="text-[13.5px]">Sample Drive</b>
          <p className="text-[12px] text-ink-3">With sample data this stands in for Google’s picker.</p>
          {SAMPLE_DRIVE.map((s) => (
            <label key={s.id} className="flex items-center gap-2.5 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={sample.includes(s.id)} onChange={(e) => { const v = e.target.checked; setSample((cur) => (v ? [...(cur ?? []), s.id] : (cur ?? []).filter((x) => x !== s.id))) }} />
              {s.folder ? <Folder size={14} className="text-ink-3" /> : <ImageIcon size={14} className="text-ink-3" />}
              <span className="flex-1 font-semibold">{s.name}</span>
              {s.folder && <span className="text-[12px] text-ink-3 tnum">{fmt.count(s.count)} files</span>}
            </label>
          ))}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSample(null)}>Cancel</Button>
            <Button variant="primary" disabled={!sample.length} onClick={() => { const ids = sample; setSample(null); void expand(ids).catch((e) => toast.error('Couldn’t read those', errorMessage(e))) }}>Select</Button>
          </div>
        </div>
      )}

      {tab === 'new' && picked && (
        <>
          <div className="rounded-[10px] border border-line px-3.5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <b className="text-[13.5px]">What will come in</b>
              <span className="text-[12.5px] text-ink-3 tnum">{groups.length} album{groups.length === 1 ? '' : 's'} · {photosLabel(toImport)}</span>
            </div>
            {groups.length === 0 ? <p className="mt-2 text-[13px] text-ink-2">{picked.closedFolders.length ? 'Nothing yet: open the folder below and select its photos.' : 'No photos Frameline can import in what you picked.'}</p> : (
              <ul className="mt-2 flex flex-col gap-2">
                {groups.map((g) => (
                  <li key={g.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-[13px] sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.3fr)_3.5rem]">
                    <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold" title={g.label}>{g.key === LOOSE ? <ImageIcon size={13} className="shrink-0 text-ink-3" /> : <Folder size={13} className="shrink-0 text-ink-3" />}<span className="truncate">{g.label}</span></span>
                    <span className="text-right text-[12.5px] text-ink-3 tnum sm:order-last">{fmt.count(g.count)}</span>
                    <span className="hidden text-ink-3 sm:inline">→</span>
                    <span className="col-span-2 flex min-w-0 items-center gap-2 sm:col-span-1">
                      <input value={names[g.key] ?? g.target} onChange={(e) => setNames((n) => ({ ...n, [g.key]: e.target.value }))} aria-label={`Album for ${g.label}`} title={names[g.key] ?? g.target}
                        className="h-8 min-w-0 flex-1 rounded-control border border-line-2 bg-surface px-2 text-[13px] outline-none focus:border-accent" />
                      {g.albumId && <span className="shrink-0 text-[12px] text-ink-3">adds to it</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {reasons.length > 0 && (
              <p className="mt-2 text-[12.5px] text-ink-2">Left out: {reasons.map(([why, n]) => `${fmt.count(n)} · ${why}`).join('; ')}.</p>
            )}
          </div>
          {picked.closedFolders.length > 0 && (
            <div className="flex flex-col gap-2 rounded-[10px] bg-warn-soft px-3 py-2.5 text-[12.5px] text-warn">
              <span>Google shows Frameline only the photos you select, not whole folders. Open each folder here, click one photo, press End until you reach the last one, then Ctrl+A and Select.</span>
              <span className="flex flex-wrap gap-2">
                {picked.closedFolders.map((f) => <Button key={f.id} size="sm" loading={choosing} onClick={() => void choose(f)}><Folder size={13} /> Open {f.name}</Button>)}
              </span>
            </div>
          )}
          {picked.unreadable > 0 && (
            <p className="rounded-[10px] bg-warn-soft px-3 py-2.5 text-[12.5px] text-warn">Google didn’t let Frameline open {photosLabel(picked.unreadable)} you picked. Press Add more photos and select them again.</p>
          )}
          {picked.items.some((i) => i.folderPath) && picked.closedFolders.length === 0 && (
            <p className="text-[12.5px] text-ink-2">Fewer photos than you expected? Press Add more photos, open the folder and select them there.</p>
          )}
          {!light && <RadioCardGroup<'web' | 'original'> label="Quality" columns={2} value={quality} onChange={setQuality} options={[
            { value: 'web', title: 'Standard', description: 'Counts as 1 photo each' },
            { value: 'original', title: 'Original files', description: 'Full quality. Counts as 2 photos each' },
          ]} />}
          <div>
            <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className="inline-flex min-h-[32px] items-center gap-1 text-[13px] font-bold text-accent-text">
              More options: watermark, subfolders <ChevronDown size={13} className={cn('transition-transform', more && 'rotate-180')} />
            </button>
            {more && (
              <div className="mt-1.5 flex flex-col divide-y divide-line rounded-[10px] border border-line">
                <label className="flex items-center gap-3 px-3 py-2.5"><span className="flex-1 text-[13.5px] font-bold">Add my watermark</span><Toggle label="Add my watermark" checked={watermark} onCheckedChange={setWatermark} /></label>
                <label className="flex items-center gap-3 px-3 py-2.5">
                  <span className="min-w-0 flex-1"><b className="block text-[13.5px]">Put subfolders in their parent’s album</b><span className="text-[12.5px] text-ink-2">Off: each subfolder becomes its own album.</span></span>
                  <Toggle label="Put subfolders in their parent’s album" checked={merge} onCheckedChange={setMerge} />
                </label>
              </div>
            )}
          </div>
          {over > 0 && (
            <p className="rounded-[10px] bg-warn-soft px-3 py-2.5 text-[12.5px] text-warn">
              That’s {photosLabel(over)} more than this event can hold. Pick fewer, or add photos to the event first. <Link to="/plan" className="font-bold underline">See plans</Link>
            </p>
          )}
          <p className="text-[12px] text-ink-3">Photos already in this event are skipped. {light ? 'Your full-size photos stay in Google Drive, so don’t delete them there: guests’ full-size downloads come from it.' : 'Imported photos count against your plan like uploads.'}</p>
        </>
      )}

      {tab === 'running' && (!running.length ? (
        finished ? (
          <EmptyState icon={<CheckCircle2 size={22} />} title={`${photosLabel(finished.done)} ${finished.done === 1 ? 'is' : 'are'} in`}
            body={[finished.skipped ? `${fmt.count(finished.skipped)} were already here or couldn’t be used.` : '', finished.failed ? `${fmt.count(finished.failed)} didn’t come in: see Past.` : '', 'Guests can see them now.'].filter(Boolean).join(' ')}
            action={<div className="flex flex-wrap justify-center gap-2"><Button onClick={() => setTab('new')}>Import more</Button><Button variant="primary" onClick={() => onOpenChange(false)}>See the photos</Button></div>} />
        ) : <EmptyState icon={<HardDriveDownload size={22} />} title="Nothing importing right now" body="Imports keep going after you close this window." action={<Button onClick={() => setTab('new')}>Start an import</Button>} />
      ) : running.map((j) => (
        <div key={j.id} className="rounded-[10px] border border-line px-3.5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b className="text-[13.5px]">{j.name}</b>
            <Button size="sm" variant="danger" loading={stop.isPending && stop.variables === j.id} onClick={() => void askStop(j)}>Stop import</Button>
          </div>
          <Meter value={j.done + j.skipped + j.failed} max={j.total || 1} className="my-2" label={`${j.done} of ${j.total} imported`} />
          <div className="text-[12.5px] text-ink-2 tnum">
            {fmt.count(j.done)} of {fmt.count(j.total)}{light ? '' : j.quality === 'original' ? ' · Original files' : ' · Standard'}{j.albumsCreated ? ` · ${j.albumsCreated} new album${j.albumsCreated === 1 ? '' : 's'}` : ''}{j.skipped ? ` · ${fmt.count(j.skipped)} skipped` : ''}{j.failed ? ` · ${fmt.count(j.failed)} failed` : ''}
          </div>
        </div>
      )))}

      {tab === 'past' && (!past.length ? (
        <EmptyState icon={<HardDriveDownload size={22} />} title="No finished imports yet" body="Finished, stopped and failed imports show here." />
      ) : (
        <ul className="divide-y divide-line rounded-[10px] border border-line">
          {past.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 text-[13px]">
              {j.status === 'done' ? <CheckCircle2 size={15} className="text-ok" /> : j.status === 'cancelled' ? <CircleSlash size={15} className="text-ink-3" /> : <XCircle size={15} className="text-bad" />}
              <div className="min-w-0 flex-1">
                <b className="block truncate">{j.name}</b>
                <span className="text-[12px] text-ink-2">{fmt.dateTime(j.finishedAt ?? j.createdAt)} · {photosLabel(j.done)}{j.skipped ? ` · ${fmt.count(j.skipped)} skipped` : ''}{j.failed ? ` · ${fmt.count(j.failed)} failed` : ''}{j.error ? ` · ${j.error}` : ''}</span>
              </div>
              <Chip tone={j.status === 'done' ? 'ok' : j.status === 'failed' ? 'bad' : 'neutral'}>{j.status === 'done' ? 'Done' : j.status === 'failed' ? 'Failed' : 'Stopped'}</Chip>
            </li>
          ))}
        </ul>
      ))}
    </Modal>
  )
}

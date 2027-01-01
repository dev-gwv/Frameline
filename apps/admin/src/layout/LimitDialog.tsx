import { useEffect, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { CheckCircle2, Cloud, HardDrive, MessageCircle } from 'lucide-react'
import { Button, Modal } from '@frameline/ui'
import { useServerFeatures } from '../lib/api'
import { ask, closeAsk, useAsk, type AskKind } from '../lib/ask'
import { useAuth } from '../lib/auth'
import { GoogleDriveIcon } from '../lib/drive'
import { useKindOf } from '../lib/gallery-kind'
import { useDrive, useDriveOnly, useEvents, useStudio } from '../lib/queries'
import { useTalkToUs } from '../pages/plan/talkToUs'
import { useNoPlan } from '../pages/workspace/NoPlan'

interface Words { title: string; body: ReactNode; /** Written into the WhatsApp message; none = no WhatsApp button. */ want?: string }

const WORDS: Record<AskKind, Words> = {
  upload: {
    title: 'Photos come from Google Drive', want: 'a Frameline plan to upload from my computer',
    body: 'Your Studio AutoPilot plan includes galleries made from your Google Drive. Uploading from a computer comes with a separate Frameline plan.',
  },
  storage: {
    title: 'Storage needs a Frameline plan', want: 'a Frameline plan with storage',
    body: 'Your Studio AutoPilot plan includes galleries made from your Google Drive, where your full-size photos stay. Uploading from a computer and storing full-size photos with us come with a separate Frameline plan.',
  },
  guests: {
    title: 'Guest uploads need a Frameline plan', want: 'a Frameline plan with guest uploads',
    body: 'Photos guests add have to be stored with us, so this comes with a separate Frameline plan. Guests can still see and download every photo you import.',
  },
  'drive-gallery': { title: 'This is a Drive gallery', body: 'Its photos come from Google Drive only. Put these photos in your Drive, then import them. To upload from a computer, make a storage gallery.' },
  'storage-gallery': { title: 'This is a storage gallery', body: 'Its photos are uploaded from a computer. To bring photos in from Google Drive, make a Drive gallery.' },
  plan: { title: 'You can’t add photos right now', want: 'a Frameline plan', body: 'Your plan doesn’t cover new photos. Your galleries stay open.' },
  full: { title: 'There isn’t enough room', want: 'room for more photos', body: 'These photos don’t fit in your plan. Pick fewer, or ask us for more room.' },
  drive: { title: 'Connect Google Drive first', body: 'Your photos come in from your own Google Drive. Connect it once, and you can import into any Drive gallery.' },
}

/** What works today, said under a "needs a plan" message. */
const STEPS = ['Put the photos in a Google Drive folder', 'Press From Drive in the gallery and pick them', 'Share the link: guests see a sharp, fast copy']

/** Shows what `ask()` was called with. Mounted once, in the app shell. */
export function LimitDialog() {
  const a = useAsk()
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const { user } = useAuth()
  const talk = useTalkToUs()
  const driveOnly = useDriveOnly()
  const kindOf = useKindOf()
  const { driveImport } = useServerFeatures()
  const events = useEvents().data
  // The words stay while the dialog fades out.
  const [last, setLast] = useState(a)
  useEffect(() => { if (a) setLast(a) }, [a])
  const shown = a ?? last
  if (!shown) return null

  const { kind, detail } = shown
  const w = WORDS[kind]
  const owner = !user || user.role === 'owner'
  const id = /^\/events\/([^/]+)/.exec(pathname)?.[1]
  const event = events?.find((e) => e.id === id || e.shortId === id)
  const go = (to?: string) => { closeAsk(); if (to) navigate(to) }
  const importHere = event && kindOf(event).drive
  // Asked from the New event window: back to it, with what was typed.
  const making = new URLSearchParams(search).has('new')
  const primary: { label: string; to?: string } | null = kind === 'drive'
    ? owner ? { label: 'Connect Google Drive', to: '/settings/drive' } : null
    : kind === 'plan' || kind === 'full' || !driveImport ? null
    : making ? { label: 'Make a Drive gallery' }
    : kind === 'storage-gallery' ? { label: 'New Drive gallery', to: '/events?new=1&kind=drive' }
    : importHere ? { label: 'Import from Google Drive', to: `/events/${event.id}?modal=import` }
    : event ? { label: 'New Drive gallery', to: '/events?new=1&kind=drive' }
    : { label: 'Import from Google Drive', to: '/?upload=drive' }
  const steps = kind === 'upload' || kind === 'storage'

  return (
    <Modal open={!!a} onOpenChange={(v) => !v && closeAsk()} title={w.title} width={500}
      footer={<>
        {w.want ? <Button icon={<MessageCircle size={14} />} onClick={() => { closeAsk(); talk(w.want!) }}>WhatsApp us</Button>
          : <Button variant="ghost" onClick={closeAsk}>Close</Button>}
        {primary ? <Button variant="primary" icon={kind === 'storage-gallery' ? undefined : <GoogleDriveIcon size={15} />} onClick={() => go(primary.to)}>{primary.label}</Button>
          : w.want ? <Button variant="ghost" onClick={closeAsk}>Close</Button> : null}
      </>}>
      <p className="text-[14px] text-ink-2">{detail ?? w.body}</p>
      {kind === 'drive' && !owner && <p className="text-[13.5px] text-ink-2">Ask the studio owner to connect it, in Settings → Google Drive.</p>}
      {steps && driveOnly && (
        <div className="rounded-[10px] bg-sunk px-3.5 py-3">
          <b className="text-[13.5px]">What you can do now</b>
          <ol className="mt-1.5 flex flex-col gap-1.5">
            {STEPS.map((s, i) => <li key={s} className="flex gap-2 text-[13px] text-ink-2"><span className="grid size-5 shrink-0 place-items-center rounded-full bg-accent-soft text-[11.5px] font-bold text-accent-text">{i + 1}</span>{s}</li>)}
          </ol>
        </div>
      )}
    </Modal>
  )
}

const SEEN = 'frameline.drive-only-seen'
const seenBy = (studioId: string) => { try { return localStorage.getItem(SEEN) === studioId } catch { return true } }

/**
 * Said once to everyone in a studio whose galleries come from Google Drive only: what changed, what stays. Waits
 * while another window is open (a link that opens the import window shows that first).
 */
export function DriveOnlyWelcome() {
  const driveOnly = useDriveOnly()
  const noPlan = useNoPlan()
  const studioId = useStudio().data?.id
  const { search } = useLocation()
  const navigate = useNavigate()
  const { user } = useAuth()
  const drive = useDrive(driveOnly).data
  const asking = useAsk()
  const [done, setDone] = useState(false)
  const q = new URLSearchParams(search)
  const busy = !!asking || ['modal', 'new', 'upload'].some((k) => q.has(k))
  const open = driveOnly && !noPlan && !!studioId && !done && !busy && !seenBy(studioId)
  const close = () => { try { localStorage.setItem(SEEN, studioId!) } catch { /* private window: shows again */ } setDone(true) }
  const connect = (!user || user.role === 'owner') && !!drive && (!drive.connected || drive.status === 'revoked')
  const points = [
    { icon: <GoogleDriveIcon size={17} />, title: 'Photos come from Google Drive', text: 'Press From Drive in a gallery and pick them. Each folder becomes an album.' },
    { icon: <Cloud size={17} />, title: 'Full-size photos stay in your Drive', text: 'Guests see a sharp, fast copy. Don’t delete the photos from your Drive.' },
    { icon: <CheckCircle2 size={17} />, title: 'Your galleries are as they were', text: 'Links, PINs and every photo already in them keep working.' },
    { icon: <HardDrive size={17} />, title: 'Uploading from a computer is separate', text: 'It comes with a Frameline plan, which also stores your full-size photos and lets guests add theirs.' },
  ]
  return (
    <Modal open={open} onOpenChange={(v) => !v && close()} title="How your galleries work" description="Included with Studio AutoPilot" width={520}
      footer={<>
        <Button variant="ghost" onClick={() => { close(); ask('storage') }}>About storage</Button>
        {connect ? <Button variant="primary" icon={<GoogleDriveIcon size={15} />} onClick={() => { close(); navigate('/settings/drive') }}>Connect Google Drive</Button>
          : <Button variant="primary" onClick={close}>Got it</Button>}
      </>}>
      <ul className="flex flex-col gap-3.5">
        {points.map((p) => (
          <li key={p.title} className="flex gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-control bg-accent-soft text-accent-text">{p.icon}</span>
            <span><b className="block text-[14px]">{p.title}</b><span className="text-[13px] text-ink-2">{p.text}</span></span>
          </li>
        ))}
      </ul>
    </Modal>
  )
}

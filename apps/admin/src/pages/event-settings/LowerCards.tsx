import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, Droplet, ExternalLink, FolderOpen, HardDrive, MoreHorizontal, Palette, Plus, ShoppingBag, Tag, Trash2, Upload, UserCog } from 'lucide-react'
import { fmt, type EventHost, type HostAccess, type PhotosFrom } from '@frameline/shared'
import { Avatar, Button, Chip, ConfirmDialog, Meter, Modal, SettingRow, Skeleton, Toggle, Menu, useToast } from '@frameline/ui'
import { errorMessage, useApi, useServerFeatures } from '../../lib/api'
import { ask } from '../../lib/ask'
import { confirmFirst } from '../../lib/confirm'
import { GoogleDriveIcon, driveFolderUrl } from '../../lib/drive'
import { useDrive, useDriveOnly, usePrices, useStoreSettings } from '../../lib/queries'
import { useGalleryKind } from '../../lib/gallery-kind'
import { galleryUrl, useModalParam } from '../../lib/url'
import { trashQuestion } from '../events/questions'
import { PriceRows, pricesValid } from '../sell/Prices'
import { AddHostModal } from './HostModal'
import { SettingsCard, TextLink, ToggleRow, type CardProps } from './parts'

export function LookCard({ event, set }: CardProps) {
  const navigate = useNavigate()
  const s = event.settings
  return (
    <SettingsCard id="watermark" title="Watermark and look">
      <SettingRow
        icon={<Droplet size={15} />} title="Watermark"
        description={s.watermarkOff ? 'Off: guests see clean photos' : <>Your studio watermark · <TextLink onClick={() => navigate(`/watermark?event=${event.id}`)}>Use a different one</TextLink></>}
        control={<Toggle label="Watermark" checked={!s.watermarkOff} onCheckedChange={(v) => set({ watermarkOff: !v })} />}
      />
      <SettingRow
        icon={<Palette size={15} />} title="Cover and colours" description="Uses your studio look"
        control={<Button size="sm" className="max-sm:h-10" onClick={() => navigate('/settings/profile')}>Edit</Button>}
      />
    </SettingsCard>
  )
}

export function SellingCard({ event, set }: CardProps) {
  const navigate = useNavigate()
  const [pricing, setPricing] = useState(false)
  const store = useStoreSettings()
  const s = event.settings
  const ready = !!store.data?.payout.verified
  const { payments } = useServerFeatures()
  if (!payments) return (
    <SettingsCard id="selling" title="Selling">
      <SettingRow
        icon={<ShoppingBag size={15} />} title="Sell photos from this event"
        description="Not switched on yet: guests can’t pay by card or UPI, so nothing is for sale."
        control={s.storeEnabled ? <Toggle label="Sell photos from this event" checked onCheckedChange={(v) => !v && set({ storeEnabled: false })} /> : undefined}
      />
    </SettingsCard>
  )
  return (
    <SettingsCard id="selling" title="Selling">
      {ready || s.storeEnabled ? (
        <SettingRow
          icon={<ShoppingBag size={15} />} title="Sell photos from this event"
          description={s.storeEnabled ? <>On: guests can buy photos and prints · <TextLink onClick={() => navigate('/sell')}>Prices and orders</TextLink></> : 'Off: nothing is for sale'}
          control={<Toggle label="Sell photos from this event" checked={s.storeEnabled} onCheckedChange={(v) => set({ storeEnabled: v })} />}
        />
      ) : (
        <SettingRow
          icon={<ShoppingBag size={15} />} title="Sell photos from this event"
          description={store.isLoading ? 'Checking…' : 'Off · set up selling first'}
          control={<Button size="sm" className="max-sm:h-10" disabled={store.isLoading} onClick={() => navigate('/sell')}>Set up</Button>}
        />
      )}
      {s.storeEnabled && (
        <>
          <SettingRow
            icon={<Tag size={15} />} title="Prices"
            description={Object.keys(s.priceOverrides ?? {}).length ? 'Own prices for this event' : 'Your default prices'}
            control={<Button size="sm" className="max-sm:h-10" onClick={() => setPricing(true)}>Change</Button>}
          />
          <ToggleRow
            icon={<Droplet size={15} />} title="“For sale” watermark on previews" checked={s.forSaleWatermark ?? true}
            onChange={(v) => set({ forSaleWatermark: v })}
            description={(s.forSaleWatermark ?? true) ? 'Removed from bought photos' : 'Off: previews show your normal watermark'}
          />
        </>
      )}
      <EventPricesModal open={pricing} onOpenChange={setPricing} overrides={s.priceOverrides ?? {}} onSave={(priceOverrides) => set({ priceOverrides })} />
    </SettingsCard>
  )
}

/** This event's prices (settings.priceOverrides): starts from the studio's price list; only changed prices are stored. */
function EventPricesModal({ open, onOpenChange, overrides, onSave }: {
  open: boolean; onOpenChange: (v: boolean) => void; overrides: Record<string, number>; onSave: (o: Record<string, number>) => void
}) {
  const prices = usePrices()
  const [draft, setDraft] = useState<Record<string, string>>({})
  useEffect(() => { if (open) setDraft(Object.fromEntries(Object.entries(overrides).map(([k, v]) => [k, String(v)]))) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = prices.data ?? []
  const save = () => {
    onSave(Object.fromEntries(list.filter((p) => draft[p.id] !== undefined && Number(draft[p.id]) !== p.price).map((p) => [p.id, Number(draft[p.id])])))
    onOpenChange(false)
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Prices for this event" width={540}
      description="Starts from your default prices. Changes here apply to this event only."
      footer={<>
        <Button variant="ghost" className="mr-auto" onClick={() => setDraft({})}>Use default prices</Button>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button variant="primary" disabled={!prices.data || !pricesValid(list, draft)} onClick={save}>Save prices</Button>
      </>}>
      {prices.isLoading ? <Skeleton className="h-48" /> : <div className="rounded-card border border-line px-3.5"><PriceRows prices={list} value={draft} onChange={(id, v) => setDraft((d) => ({ ...d, [id]: v }))} /></div>}
    </Modal>
  )
}

export function HostsCard({ event, update }: CardProps) {
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  // No email set up (server switch): invites are saved but nothing goes out, so the studio sends the link itself.
  const { email: emailOn } = useServerFeatures()
  const inviteText = (h: EventHost) =>
    `You've been added as a host for ${event.name}${h.access === 'upload' ? ' so you can upload photos' : ''}. Open ${galleryUrl(event.shortId)} and sign in with ${h.email || h.phone} to accept.`
  const copyInvite = async (h: EventHost) => {
    try { await navigator.clipboard.writeText(inviteText(h)); toast.success('Invite message copied', 'Send it on WhatsApp or by email.') }
    catch { toast.error('Couldn’t copy', inviteText(h)) }
  }
  const remove = (h: EventHost) => {
    const before = event.hosts
    void update({ hosts: before.filter((x) => x.id !== h.id) })
    toast.undo(`${h.name} removed as host`, () => void update({ hosts: before }))
  }
  const access = (h: EventHost): HostAccess => h.access ?? 'full'
  const setAccess = (h: EventHost, a: HostAccess) => {
    void update({ hosts: event.hosts.map((x) => (x.id === h.id ? { ...x, access: a } : x)) }).then((err) => {
      if (!err) toast.success(a === 'full' ? `${h.name} can now see everything` : `${h.name} can now only upload photos`)
    })
  }
  return (
    <SettingsCard id="hosts" title="Hosts">
      {event.hosts.length === 0 && <p className="py-2 text-[13px] text-ink-2">No hosts yet. Add the couple or the planner so they can see everything, or a second shooter to upload.</p>}
      {event.hosts.map((h) => (
        <div key={h.id} className="flex items-center gap-3 border-t border-line py-3 first:border-t-0">
          <Avatar name={h.name} tone="neutral" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13.5px] font-bold">{h.name}{h.status === 'invited' && <Chip tone="accent">{emailOn && h.email ? 'Invite sent' : 'Not joined yet'}</Chip>}</div>
            <div className="text-[12.5px] text-ink-2">{access(h) === 'upload' ? 'Can only upload photos' : 'Can upload and change settings'}</div>
          </div>
          <Menu width={280} items={[
            ...(h.status === 'invited' ? [{ label: 'Copy invite message', description: 'Send it to them yourself', icon: <Copy size={15} />, onSelect: () => void copyInvite(h) }] : []),
            access(h) === 'upload'
              ? { label: 'Let them see everything', description: 'And change settings', icon: <UserCog size={15} />, onSelect: () => setAccess(h, 'full') }
              : { label: 'Only let them upload', description: 'For a second shooter', icon: <Upload size={15} />, onSelect: () => setAccess(h, 'upload') },
            'separator',
            { label: 'Remove host', icon: <Trash2 size={15} />, danger: true, onSelect: () => remove(h) },
          ]} trigger={<Button variant="ghost" size="icon" aria-label={`More for ${h.name}`} className="max-sm:size-11"><MoreHorizontal size={16} /></Button>} />
        </div>
      ))}
      <div className="border-t border-line py-3 first:border-t-0">
        <Button size="sm" icon={<Plus size={13} />} className="max-sm:h-10" onClick={() => setAdding(true)}>Add a host</Button>
      </div>
      <AddHostModal open={adding} onOpenChange={setAdding} existing={event.hosts}
        onAdd={(h) => {
          void update({ hosts: [...event.hosts, h] }).then((err) => {
            if (err) return
            if (emailOn && h.email) toast.success(`Invite sent to ${h.email}`)
            else {
              void navigator.clipboard.writeText(inviteText(h)).then(
                () => toast.success(`${h.name} added as a host`, 'Nothing was emailed. The invite message is copied: send it to them on WhatsApp.'),
                () => toast.success(`${h.name} added as a host`, 'Nothing was emailed. Use ⋯ → Copy invite message and send it to them.'),
              )
            }
          })
        }} />
    </SettingsCard>
  )
}

export function LimitCard({ event, onAdd, onDetails }: CardProps & { onAdd: () => void; onDetails: () => void }) {
  const used = event.photoLimit ? event.photoCount / event.photoLimit : 0
  // Photo packs are bought by card, UPI or wallet: nothing to offer while payments are off.
  const { payments } = useServerFeatures()
  return (
    <SettingsCard id="photo-limit" title="Photo limit" className="pb-4">
      <div className="mb-1.5 mt-2 flex flex-wrap justify-between gap-x-3 text-[13px]">
        <span className="tnum"><b>{fmt.count(event.photoCount)}</b> of {fmt.count(event.photoLimit)} photos</span>
        <span className="text-ink-3">Expires {fmt.date(event.expiresAt)}</span>
      </div>
      <Meter value={event.photoCount} max={event.photoLimit || 1} tone={used >= 1 ? 'bad' : used >= 0.9 ? 'warn' : 'gold'} label="Photos used" />
      <div className="mt-3 flex flex-wrap gap-2">
        {payments && <Button size="sm" className="max-sm:h-10" onClick={onAdd}>Make room for more photos</Button>}
        <Button size="sm" variant="ghost" className="max-sm:h-10" onClick={onDetails}>Edit name, date or city</Button>
      </div>
    </SettingsCard>
  )
}

export function TurnOffCard({ event, set }: CardProps) {
  const api = useApi()
  const toast = useToast()
  const navigate = useNavigate()
  const [askOff, setAskOff] = useState(false)
  const off = event.settings.disabled
  const del = async () => {
    if (!(await confirmFirst(trashQuestion(event)))) return
    try {
      await api.deleteEvent(event.id)
      navigate('/events', { replace: true })
      toast.undo(`${event.name} moved to trash`, () => {
        api.restoreEvent(event.id).then(() => toast.success(`${event.name} is back`), (e) => toast.error('Couldn’t restore the event', errorMessage(e)))
      }, 'It’s deleted for good after 30 days.')
    } catch (e) {
      toast.error('Couldn’t delete the event', errorMessage(e))
    }
  }
  return (
    <section id="turn-off" className="flex flex-col gap-3 rounded-card border border-line bg-surface p-[18px] sm:flex-row sm:items-center sm:gap-3.5 md:col-span-2">
      <div className="min-w-0 flex-1">
        <h2 className="font-sans text-[15px] font-extrabold">Turn off or delete</h2>
        <p className="text-[13px] text-ink-2">
          {off ? 'The gallery is off: guests see a “paused” message. Turn it back on any time. ' : 'Turning off hides the gallery until you turn it back on. '}
          Deleting moves the event to trash for 30 days.
        </p>
      </div>
      <div className="flex gap-2">
        {off
          ? <Button className="max-sm:h-11 max-sm:flex-1" onClick={() => { set({ disabled: false }); toast.success('The gallery is on again') }}>Turn on</Button>
          : <Button className="max-sm:h-11 max-sm:flex-1" onClick={() => setAskOff(true)}>Turn off</Button>}
        <Button variant="danger" className="max-sm:h-11 max-sm:flex-1" onClick={() => void del()}>Delete event</Button>
      </div>
      <ConfirmDialog open={askOff} onOpenChange={setAskOff} title="Turn off this gallery?" confirmLabel="Turn off"
        onConfirm={() => set({ disabled: true })}
        body="Guests will see a “this gallery is paused” message until you turn it back on. Nothing is deleted, and your links keep working afterwards." />
    </section>
  )
}

/** The kind of gallery, or for an event from before the split where its full-size files go (server has Drive set up). */
export function StorageCard({ event }: CardProps) {
  const api = useApi()
  const navigate = useNavigate()
  const toast = useToast()
  const { drive: available, driveImport } = useServerFeatures()
  const kind = useGalleryKind(event)
  const m = useModalParam()
  const drive = useDrive(available)
  const driveOnly = useDriveOnly()
  const [saving, setSaving] = useState(false)
  if (!available) return null
  const d = drive.data
  const inDrive = event.originalsIn === 'drive'
  const ready = d?.connected && d.status !== 'revoked'
  const set = async (v: boolean) => {
    setSaving(true)
    try { await api.setOriginalsIn(event.id, v ? 'drive' : 'frameline') } catch (e) { toast.error('Couldn’t change it', errorMessage(e)) } finally { setSaving(false) }
  }
  const change = async (to: PhotosFrom) => {
    if (to === 'computer' && driveOnly) { ask('storage'); return }
    if (!(await confirmFirst(to === 'drive'
      ? { title: 'Make this a Drive gallery?', body: 'Photos will come from Google Drive only, full-size files stay in your Drive, and guests can’t add their own. Once it has photos, this can’t be changed.', confirmLabel: 'Make it a Drive gallery' }
      : { title: 'Make this a storage gallery?', body: 'Photos will be uploaded from a computer and we keep the full-size files. Nothing can be imported from Google Drive. Once it has photos, this can’t be changed.', confirmLabel: 'Make it a storage gallery' }))) return
    setSaving(true)
    try { await api.setPhotosFrom(event.id, to) } catch (e) { toast.error('Couldn’t change it', errorMessage(e)) } finally { setSaving(false) }
  }
  if (event.photosFrom) {
    const isDrive = event.photosFrom === 'drive'
    return (
      <SettingsCard id="storage" title="Where photos come from">
        <SettingRow icon={isDrive ? <GoogleDriveIcon size={15} /> : <HardDrive size={15} />} title={isDrive ? 'Drive gallery' : 'Storage gallery'}
          description={<>{isDrive ? 'Photos are imported from Google Drive. Full-size photos stay there, so don’t delete them: guests’ full-size downloads come from it.' : 'Photos are uploaded from a computer, and we keep the full-size files.'}{event.photoCount === 0 && !driveOnly ? ' You can change this while the gallery is empty.' : ''}</>}
          control={event.photoCount === 0 && (isDrive || driveImport)
            ? <Button size="sm" className="max-sm:h-10" loading={saving} onClick={() => void change(isDrive ? 'computer' : 'drive')}>{isDrive ? 'Use storage instead' : 'Use Drive instead'}</Button> : undefined} />
        {isDrive && !ready && d && (
          <SettingRow icon={<HardDrive size={15} />} title={d.status === 'revoked' ? 'Google Drive needs reconnecting' : 'Google Drive isn’t connected'}
            description="Until then no photos can come in, and guests get the 2048 px copy."
            control={<Button size="sm" className="max-sm:h-10" onClick={() => navigate('/settings/drive')}>{d.status === 'revoked' ? 'Reconnect' : 'Connect'}</Button>} />
        )}
        {isDrive && kind.drive && ready && (
          <SettingRow icon={<GoogleDriveIcon size={15} />} title="Import from Google Drive" description="Each folder becomes an album."
            control={<Button size="sm" className="max-sm:h-10" onClick={() => m.open('import')}>Import</Button>} />
        )}
      </SettingsCard>
    )
  }
  return (
    <SettingsCard id="storage" title="Google Drive">
      {ready && driveOnly ? (
        <SettingRow icon={<HardDrive size={15} />} title="Full-size photos stay in your Google Drive"
          description={<>Photos come from {d.email}’s Google Drive and stay there. Guests see a sharp 2048 px copy.</>} />
      ) : ready ? (
        <SettingRow
          icon={<HardDrive size={15} />} title="Keep originals in Google Drive"
          description={inDrive
            ? <>New uploads go to Frameline → {event.name} in {d.email}’s Drive. Frameline keeps a 2048 px copy for the gallery. Photos uploaded before stay where they are.</>
            : 'Off: Frameline keeps the full-size files.'}
          control={<Toggle label="Keep originals in Google Drive" checked={inDrive} disabled={saving} onCheckedChange={(v) => void set(v)} />}
        />
      ) : (
        <SettingRow
          icon={<HardDrive size={15} />} title="Keep originals in Google Drive"
          description={d?.status === 'revoked'
            ? 'Google Drive needs reconnecting. Until then guests get the 2048 px copy of photos kept in Drive.'
            : 'Connect your Google Drive to keep this event’s full-size photos there instead.'}
          control={<Button size="sm" className="max-sm:h-10" onClick={() => navigate('/settings/drive')}>{d?.status === 'revoked' ? 'Reconnect' : 'Connect'}</Button>}
        />
      )}
      {ready && event.driveFolderId && (
        <SettingRow icon={<FolderOpen size={15} />} title="This event’s folder in Drive" description="Full-size photos uploaded while this was on, one subfolder per album."
          control={<a href={driveFolderUrl(event.driveFolderId)} target="_blank" rel="noreferrer"><Button size="sm" className="max-sm:h-10" icon={<ExternalLink size={13} />}>Open</Button></a>} />
      )}
      {driveImport && (
        <SettingRow icon={<GoogleDriveIcon size={15} />} title="Import from Google Drive" description="Bring in a finished shoot. Each folder becomes an album."
          control={<Button size="sm" className="max-sm:h-10" onClick={() => m.open('import')}>Import</Button>} />
      )}
    </SettingsCard>
  )
}

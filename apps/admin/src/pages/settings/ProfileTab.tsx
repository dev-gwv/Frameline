import { useEffect, useMemo, useRef, useState } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { type Studio } from '@frameline/shared'
import { Button, Card, cn, Field, Input, Skeleton, Textarea, Tip, useToast } from '@frameline/ui'
import { useApi } from '../../lib/api'
import { useAction, useStudio } from '../../lib/queries'
import { useQueryClient } from '@tanstack/react-query'
import { QueryError } from '../system'
import { EMAIL_RE } from '../wallet/lib'
import { assetAccept, useAssetUpload } from '../wallet/assets'
import { SectionTitle } from './SideList'

const COLOURS = ['#8C2F39', '#1B1712', '#C08A2C', '#2A8A8F', '#386641', '#6B4F7A']
const URL_RE = /^https:\/\/[^\s.]+\.\S+$/
interface Form {
  name: string; handle: string; about: string; phone: string; whatsapp: string; email: string; website: string; instagram: string; city: string
  brandColor: string; logoUrl: string; coverUrl: string
}
const pick = (s: Studio): Form => ({
  name: s.name, handle: s.handle, about: s.about ?? '', phone: s.phone, whatsapp: s.whatsapp ?? '', email: s.email, website: s.website ?? '', instagram: s.instagram ?? '',
  city: s.city, brandColor: s.brandColor, logoUrl: s.logoUrl ?? '', coverUrl: s.coverUrl ?? '',
})
/** "mystudio.in" is what people type; a link needs the https:// in front. */
const site = (v: string) => (v && !/^https?:\/\//i.test(v) ? `https://${v}` : v)
/** Form → Studio patch. Empty strings clear optional fields (undefined would be dropped from the JSON body). */
function toPatch(f: Form): Partial<Studio> {
  return {
    name: f.name.trim(), handle: f.handle, about: f.about, phone: f.phone.trim(), whatsapp: f.whatsapp.trim(), email: f.email.trim(), website: site(f.website), instagram: f.instagram,
    city: f.city.trim(), brandColor: f.brandColor, logoUrl: f.logoUrl, coverUrl: f.coverUrl,
  }
}

export function ProfileTab() {
  const q = useStudio()
  if (q.isError) return <QueryError error={q.error} retry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-[480px]" />
  return <ProfileForm studio={q.data} />
}

function ProfileForm({ studio }: { studio: Studio }) {
  const api = useApi()
  const toast = useToast()
  const qc = useQueryClient()
  const [form, setForm] = useState<Form>(() => pick(studio))
  const [tried, setTried] = useState(false)
  const logoRef = useRef<HTMLInputElement>(null)
  const coverRef = useRef<HTMLInputElement>(null)
  const logoUp = useAssetUpload('studio-logo')
  const coverUp = useAssetUpload('studio-cover')
  // Take in server changes without wiping unsaved edits.
  const base = useRef(pick(studio))
  useEffect(() => {
    const next = pick(studio)
    setForm((f) => (JSON.stringify(f) === JSON.stringify(base.current) ? next : f))
    base.current = next
  }, [studio])

  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }))
  const dirty = JSON.stringify(form) !== JSON.stringify(pick(studio))
  const errors = useMemo(() => {
    const e: Partial<Record<string, string>> = {}
    if (!form.name.trim()) e.name = 'Enter your studio name'
    if (!/^[a-z0-9-]{3,30}$/.test(form.handle)) e.handle = '3–30 lowercase letters, numbers or dashes'
    if (form.about.length > 1000) e.about = 'Keep it under 1,000 characters'
    // Phone and city are optional: a studio changing its logo shouldn't be stopped by them.
    if (form.phone.trim() && !/^\+?[\d\s-]{10,15}$/.test(form.phone.trim())) e.phone = 'Enter a mobile number like +91 98200 41177, or leave it empty'
    if (!EMAIL_RE.test(form.email)) e.email = 'Enter a valid email'
    if (form.website && !URL_RE.test(site(form.website))) e.website = 'Enter an address like https://mystudio.in'
    if (form.whatsapp && !/^\+?[\d\s-]{10,15}$/.test(form.whatsapp)) e.whatsapp = 'Enter a WhatsApp number like +91 98200 41177, or leave it empty'
    if (form.instagram && !/^@?[A-Za-z0-9._]{1,30}$/.test(form.instagram)) e.instagram = 'Use your handle, like @northlight.studio'
    if (!/^#[0-9a-fA-F]{6}$/.test(form.brandColor)) e.brandColor = 'Use a hex colour like #8C2F39'
    return e
  }, [form])
  const show = (k: string) => (tried || k === 'website' ? errors[k] : undefined)

  // Only what was changed here goes: sending the whole form put back anything someone else had just saved.
  const save = useAction(() => {
    const was = pick(studio)
    const all = toPatch(form)
    return api.updateStudio(Object.fromEntries(Object.entries(all).filter(([k]) => form[k as keyof Form] !== was[k as keyof Form])))
  }, {
    success: 'Profile saved',
    onSuccess: (saved) => { setTried(false); base.current = pick(saved); setForm(pick(saved)); qc.setQueryData(['studio'], saved) },
  })

  const submit = () => {
    setTried(true)
    if (Object.keys(errors).length) { toast.error('Some details need fixing', 'Fields with a problem are marked in red.'); return }
    save.mutate(undefined)
  }
  // Uploaded with api.uploadAsset; the asset URL is saved on the studio with "Save changes".
  const onImage = async (f: File | undefined, kind: 'logo' | 'cover') => {
    if (!f) return
    const asset = await (kind === 'logo' ? logoUp : coverUp).upload(f)
    if (asset) set(kind === 'logo' ? { logoUrl: asset.url } : { coverUrl: asset.url })
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionTitle title="Studio profile" description="Shown to guests in your galleries and on your studio page." />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] [&>*]:min-w-0">
        <Card className="flex flex-col gap-3">
          <h3 className="font-sans text-[15px] font-extrabold">Studio and contact</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Studio name" error={show('name')} htmlFor="p-name"><Input id="p-name" value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Handle" error={show('handle')} hint="A short name for your studio. Photos guests download are named with it." htmlFor="p-handle">
              <Input id="p-handle" value={form.handle} onChange={(e) => set({ handle: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} />
            </Field>
          </div>
          <Field label={<span className="flex justify-between">About <span className={cn('font-medium tnum', form.about.length > 1000 ? 'text-bad' : 'text-ink-3')}>{form.about.length.toLocaleString('en-IN')} / 1,000</span></span>} error={show('about')} htmlFor="p-about">
            <Textarea id="p-about" rows={4} value={form.about} onChange={(e) => set({ about: e.target.value })} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone (optional)" error={show('phone')} htmlFor="p-phone"><Input id="p-phone" type="tel" value={form.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
            <Field label="WhatsApp (optional)" error={show('whatsapp')} hint="Guests message this number. Empty: your phone." htmlFor="p-wa"><Input id="p-wa" type="tel" placeholder={form.phone || '+91 98200 41177'} value={form.whatsapp} onChange={(e) => set({ whatsapp: e.target.value })} /></Field>
            <Field label="Email" error={show('email')} htmlFor="p-email"><Input id="p-email" type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} /></Field>
            <Field label="Website" error={show('website')} htmlFor="p-web"><Input id="p-web" placeholder="https://" value={form.website} onChange={(e) => set({ website: e.target.value.trim() })} /></Field>
            <Field label="Instagram" error={show('instagram')} htmlFor="p-ig"><Input id="p-ig" placeholder="@yourstudio" value={form.instagram} onChange={(e) => set({ instagram: e.target.value.trim() })} /></Field>
            <Field label="City (optional)" error={show('city')} htmlFor="p-city"><Input id="p-city" value={form.city} onChange={(e) => set({ city: e.target.value })} /></Field>
          </div>
        </Card>

        <Card className="flex flex-col gap-3">
          <h3 className="font-sans text-[15px] font-extrabold">Brand</h3>
          <Field label="Brand colour" error={show('brandColor')}>
            <div className="flex flex-wrap items-center gap-2">
              {COLOURS.map((c) => (
                <Tip key={c} label={c}>
                  <button type="button" aria-label={`Brand colour ${c}`} onClick={() => set({ brandColor: c })} className={cn('size-7 rounded-full border border-line-2', form.brandColor.toUpperCase() === c && 'outline-2 outline-offset-2 outline-marker')} style={{ background: c }} />
                </Tip>
              ))}
              <Input aria-label="Brand colour hex" className="w-28 uppercase" maxLength={7} value={form.brandColor} onChange={(e) => set({ brandColor: e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}` })} />
            </div>
          </Field>
          <Field label="Logo" hint="Square PNG, JPG or WebP, up to 10 MB" error={logoUp.error}>
            <div className="flex items-center gap-3">
              <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-card border border-line bg-sunk font-display text-[22px] font-semibold" style={form.logoUrl ? undefined : { background: form.brandColor, color: '#fff' }}>
                {form.logoUrl ? <img src={form.logoUrl} alt="Studio logo" className="size-full object-cover" /> : form.name.slice(0, 1)}
              </div>
              <Button size="sm" icon={<ImagePlus size={13} />} loading={logoUp.pending} onClick={() => logoRef.current?.click()}>{form.logoUrl ? 'Replace' : 'Upload logo'}</Button>
              {form.logoUrl && <Button size="sm" variant="ghost" onClick={() => set({ logoUrl: '' })}>Remove</Button>}
              <input ref={logoRef} type="file" hidden accept={assetAccept('studio-logo')} onChange={(e) => { onImage(e.target.files?.[0], 'logo'); e.target.value = '' }} />
            </div>
          </Field>
          <Field label="Cover photo" hint="16:9, up to 10 MB. Shown on your studio page." error={coverUp.error}>
            <div className="relative aspect-video overflow-hidden rounded-card border border-line bg-sunk">
              {form.coverUrl ? <img src={form.coverUrl} alt="Cover" className="size-full object-cover" /> : <div className="grid size-full place-items-center text-[12px] text-ink-3">No cover yet</div>}
              <div className="absolute bottom-2 right-2 flex gap-1.5">
                <Button size="sm" icon={<ImagePlus size={13} />} loading={coverUp.pending} onClick={() => coverRef.current?.click()}>{form.coverUrl ? 'Replace' : 'Upload cover'}</Button>
                {form.coverUrl && <Button size="sm" icon={<Trash2 size={13} />} onClick={() => set({ coverUrl: '' })}>Remove</Button>}
              </div>
              <input ref={coverRef} type="file" hidden accept={assetAccept('studio-cover')} onChange={(e) => { onImage(e.target.files?.[0], 'cover'); e.target.value = '' }} />
            </div>
          </Field>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto flex items-center gap-2 text-[12.5px] text-ink-2"><span className={cn('size-2 rounded-full', dirty ? 'bg-warn' : 'bg-ok')} />{dirty ? 'Unsaved changes' : 'All changes saved'}</span>
        {dirty && <Button variant="ghost" onClick={() => { setForm(pick(studio)); setTried(false) }}>Discard</Button>}
        <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={submit}>Save changes</Button>
      </div>
    </div>
  )
}

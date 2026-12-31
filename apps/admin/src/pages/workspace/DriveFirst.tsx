import { useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { Button, EmptyState, useToast } from '@frameline/ui'
import { errorMessage, useApi } from '../../lib/api'
import { useAuth } from '../../lib/auth'
import { GoogleDriveIcon, startDriveConnect } from '../../lib/drive'
import { embedded } from '../../lib/embed'
import { useDrive, useUsage } from '../../lib/queries'
import { useTalkToUs } from '../plan/talkToUs'

/**
 * Studio AutoPilot studios without a Frameline plan keep full-size photos in their own Google Drive (owner, 31 Dec):
 * what stands between them and adding photos, or null when nothing does. `plan`: their Studio AutoPilot plan has no
 * galleries, or ended. `drive`: Google Drive isn't connected, or needs reconnecting.
 */
export function useDriveFirst(enabled = true): 'plan' | 'drive' | null {
  const usage = useUsage().data
  const only = usage?.storage === 'drive'
  const drive = useDrive(only && enabled).data
  if (!only) return null
  if (!usage.saCover?.active) return 'plan'
  return drive && (!drive.connected || drive.status === 'revoked') ? 'drive' : null
}

/** Stands in for the upload options until photos have somewhere to go. `returnTo`: the page to come back to after Google. */
export function DriveFirst({ why, returnTo }: { why: 'plan' | 'drive'; returnTo: string }) {
  const api = useApi()
  const toast = useToast()
  const { user } = useAuth()
  const talk = useTalkToUs()
  const usage = useUsage().data
  const drive = useDrive(true)
  const [connecting, setConnecting] = useState(false)
  const owner = !user || user.role === 'owner'
  const whatsapp = <Button icon={<MessageCircle size={14} />} onClick={() => talk('a Frameline plan with storage')}>WhatsApp us</Button>

  if (why === 'plan') {
    const ended = usage?.saCover
    return (
      <EmptyState icon={<GoogleDriveIcon size={26} />}
        title={ended ? 'Your Studio AutoPilot plan has ended' : 'Adding photos comes with Pro and Studio Max'}
        body={ended ? 'Your galleries stay open. Renew the plan in Studio AutoPilot to add more photos, or ask us for a Frameline plan.'
          : 'Those are Studio AutoPilot plans. Already on one? Open your gallery from Studio AutoPilot once, then come back. Or ask us for a Frameline plan.'}
        action={whatsapp} />
    )
  }
  const again = drive.data?.status === 'revoked'
  const connect = async () => {
    setConnecting(true)
    try {
      if (await startDriveConnect(() => api.connectDrive(), returnTo)) { await drive.refetch(); toast.success('Google Drive connected') }
      else if (embedded) toast.success('Opened in a new tab', 'Connect Google Drive there, then add your photos.')
    } catch (e) { toast.error('Couldn’t start connecting', errorMessage(e)) } finally { setConnecting(false) }
  }
  return (
    <div className="flex flex-col gap-3">
      <EmptyState icon={<GoogleDriveIcon size={26} />} title={again ? 'Reconnect Google Drive' : 'Connect Google Drive first'}
        body={owner ? 'Your full-size photos are kept in your own Google Drive, and guests see a sharp, fast copy. Connecting takes a minute.' : 'Full-size photos are kept in the studio’s Google Drive. Ask the studio owner to connect it in Settings → Google Drive.'}
        action={owner ? <Button variant="primary" loading={connecting} onClick={() => void connect()}>{again ? 'Reconnect Google Drive' : 'Connect Google Drive'}</Button> : undefined} />
      <p className="text-center text-[12.5px] text-ink-2">Want us to store full-size photos instead? <button type="button" className="font-bold text-accent-text hover:underline" onClick={() => talk('a Frameline plan with storage')}>Ask us on WhatsApp</button></p>
    </div>
  )
}

import { MessageCircle } from 'lucide-react'
import { Button, EmptyState } from '@frameline/ui'
import { GoogleDriveIcon } from '../../lib/drive'
import { useUsage } from '../../lib/queries'
import { useTalkToUs } from '../plan/talkToUs'

/**
 * A Studio AutoPilot studio without a Frameline plan (owner, 31 Dec) whose Studio AutoPilot plan has no galleries, or
 * ended: nothing covers new photos.
 */
export function useNoPlan(): boolean {
  const usage = useUsage().data
  return usage?.storage === 'drive' && !usage.saCover?.active
}

/** Stands in for the import window's choices then. */
export function NoPlan() {
  const talk = useTalkToUs()
  const ended = useUsage().data?.saCover
  return (
    <EmptyState icon={<GoogleDriveIcon size={26} />}
      title={ended ? 'Your Studio AutoPilot plan has ended' : 'Adding photos comes with Pro and Studio Max'}
      body={ended ? 'Your galleries stay open. Renew the plan in Studio AutoPilot to add more photos, or ask us for a Frameline plan.'
        : 'Those are Studio AutoPilot plans. Already on one? Open your gallery from Studio AutoPilot once, then come back. Or ask us for a Frameline plan.'}
      action={<Button icon={<MessageCircle size={14} />} onClick={() => talk('a Frameline plan with storage')}>WhatsApp us</Button>} />
  )
}

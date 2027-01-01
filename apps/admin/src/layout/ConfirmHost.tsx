import { useEffect, useState } from 'react'
import { ConfirmDialog } from '@frameline/ui'
import { answerConfirm, useConfirmQuestion } from '../lib/confirm'

/** Shows what `confirmFirst()` asks. Mounted once, in the app shell. */
export function ConfirmHost() {
  const q = useConfirmQuestion()
  const [last, setLast] = useState(q)
  useEffect(() => { if (q) setLast(q) }, [q])
  const shown = q ?? last
  if (!shown) return null
  return (
    <ConfirmDialog open={!!q} onOpenChange={(v) => { if (!v) answerConfirm(false) }} title={shown.title} body={shown.body}
      confirmLabel={shown.confirmLabel} danger={shown.danger} onConfirm={() => answerConfirm(true)} />
  )
}

import { fmt, type PhotoEvent } from '@frameline/shared'
import type { Question } from '../../lib/confirm'

/** The words asked before a gallery closes to its guests: the same from the card, the event and its settings. */
export const archiveQuestion = (name: string): Question => ({
  title: `Archive ${name}?`, body: 'Guests can’t open the gallery while it is archived. Nothing is deleted, and you can restore it any time.', confirmLabel: 'Archive',
})
export const trashQuestion = (e: Pick<PhotoEvent, 'name' | 'photoCount'>): Question => ({
  title: `Move ${e.name} to trash?`, danger: true, confirmLabel: 'Move to trash',
  body: `Guests can’t open it any more${e.photoCount ? `, and its ${fmt.count(e.photoCount)} ${e.photoCount === 1 ? 'photo goes' : 'photos go'} with it` : ''}. You can restore it for 30 days; after that it is deleted for good.`,
})

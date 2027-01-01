import type { PhotoEvent } from '@frameline/shared'
import { useServerFeatures } from './api'
import { useDriveOnly } from './queries'

/**
 * Two kinds of gallery that never mix (owner, 1 Jan 2027): a **Drive gallery** takes photos from Google Drive only, a
 * **storage gallery** takes uploads only. Events from before the split take both; a new one nobody chose for becomes
 * whichever its first photos are. A studio on Studio AutoPilot without a Frameline plan has only Drive galleries.
 */
type Kinded = Pick<PhotoEvent, 'photosFrom' | 'photoCount'>

export interface GalleryKind {
  /** Photos can be uploaded from a computer or phone. */
  upload: boolean
  /** Photos can be imported from Google Drive. */
  drive: boolean
  /** Only the light copy is kept here: no Standard or Original choice, no guest uploads. */
  light: boolean
}

export function kindOf(e: Kinded, driveOnly: boolean, driveImport: boolean): GalleryKind {
  const undecided = !e.photosFrom && e.photoCount === 0
  return {
    upload: e.photosFrom !== 'drive' && !(driveOnly && (e.photosFrom === 'computer' || undecided)),
    drive: driveImport && e.photosFrom !== 'computer',
    light: driveOnly || e.photosFrom === 'drive',
  }
}

/** `kindOf` for any event, with what this studio and server allow filled in. */
export function useKindOf() {
  const driveOnly = useDriveOnly()
  const { driveImport } = useServerFeatures()
  return (e: Kinded) => kindOf(e, driveOnly, driveImport)
}
export const useGalleryKind = (e: Kinded) => useKindOf()(e)

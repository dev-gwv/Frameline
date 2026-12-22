import { createRequire } from 'node:module'
import sharp from 'sharp'
import { readExif, type ExifSummary } from './exif.ts'

/**
 * Opens a photo file for the rest of the processor. Two things sharp doesn't settle by itself:
 *  - iPhone photos (HEIC) can't be read by sharp's prebuilt libvips (HEVC is patented), so libheif, compiled to
 *    WebAssembly, unpacks them first.
 *  - A small file can claim a huge picture and take all the memory. Anything over MAX_PIXELS is refused; the
 *    biggest camera files are about 100 megapixels.
 */
export const MAX_PIXELS = 120_000_000
export const LIMITS = { limitInputPixels: MAX_PIXELS } as const

/** The file itself is the problem: the API marks the photo failed (422) instead of trying again. */
export class UnsupportedFile extends Error {}

export interface OpenedImage {
  /** What sharp should read: the file as it came, or a JPEG made from a HEIC. */
  source: Buffer
  exif: ExifSummary
}

/** `ftyp` box with one of the HEVC brands (AVIF, which sharp reads, has `avif`). */
export const isHeic = (b: Buffer) => b.length > 12 && b.toString('latin1', 4, 8) === 'ftyp' && /^(hei[cxms]|hev[cxms]|mif1|msf1)$/.test(b.toString('latin1', 8, 12))
  && !b.subarray(8, 64).includes('avif')

interface HeicImage { width: number; height: number; decode(): Promise<{ width: number; height: number; data: Uint8ClampedArray }> }
type HeicAll = (o: { buffer: Uint8Array }) => Promise<HeicImage[] & { dispose(): void }>

async function fromHeic(bytes: Buffer): Promise<Buffer> {
  const { all } = createRequire(import.meta.url)('heic-decode') as { all: HeicAll }
  const images = await all({ buffer: bytes })
  try {
    const img = images[0]
    if (!img) throw new UnsupportedFile('No picture in this HEIC file')
    if (img.width * img.height > MAX_PIXELS) throw new UnsupportedFile(`Too large: ${img.width} × ${img.height}`)
    const { width, height, data } = await img.decode()
    // libheif has turned it upright already. Quality 95: this copy is only read again here.
    return await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } }).removeAlpha().jpeg({ quality: 95 }).toBuffer()
  } finally {
    images.dispose()
  }
}

/** Throws UnsupportedFile when nothing here can read it (a video, a broken upload, an impossible size). */
export async function openImage(bytes: Buffer): Promise<OpenedImage> {
  try {
    if (isHeic(bytes)) {
      const exif = await sharp(bytes).metadata().then((m) => readExif(m.exif)).catch(() => ({}))
      return { source: await fromHeic(bytes), exif }
    }
    const meta = await sharp(bytes, LIMITS).metadata()
    if ((meta.width ?? 0) * (meta.height ?? 0) > MAX_PIXELS) throw new UnsupportedFile(`Too large: ${meta.width} × ${meta.height}`)
    return { source: bytes, exif: readExif(meta.exif) }
  } catch (err) {
    throw err instanceof UnsupportedFile ? err : new UnsupportedFile(String(err))
  }
}

/** The picture upright (cameras store portrait shots sideways plus a tag), as a JPEG good enough to work from. */
export async function upright(source: Buffer): Promise<Buffer> {
  try {
    return await sharp(source, LIMITS).autoOrient().flatten({ background: '#ffffff' }).jpeg({ quality: 95 }).toBuffer()
  } catch (err) {
    throw new UnsupportedFile(String(err))
  }
}

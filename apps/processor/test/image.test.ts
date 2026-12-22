import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { isHeic, openImage, UnsupportedFile, upright } from '../src/image.ts'
import { renderDownload } from '../src/render.ts'

test('opens an iPhone photo (HEIC), which sharp alone cannot', async () => {
  const heic = await readFile(new URL('./fixtures/sample.heic', import.meta.url))
  assert.ok(isHeic(heic))
  const { source } = await openImage(heic)
  const m = await sharp(await upright(source)).metadata()
  assert.equal(m.format, 'jpeg')
  assert.ok(m.width! > 0 && m.height! > 0)
  assert.equal((await sharp(await renderDownload(heic, { size: 2048 })).metadata()).format, 'jpeg')
})

test('refuses a small file that claims a huge picture, and one that is no picture', async () => {
  const bomb = await sharp({ create: { width: 12_000, height: 11_000, channels: 3, background: '#000' } }).png().toBuffer()
  await assert.rejects(openImage(bomb), UnsupportedFile)
  await assert.rejects(openImage(Buffer.from('not a picture at all, sorry')), UnsupportedFile)
  await assert.rejects(openImage(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(40)])), UnsupportedFile)
})

test('turns a sideways photo upright, then applies the studio’s own turn', async () => {
  // 40 × 20 stored on its side (orientation 6), left half red: upright it is 20 × 40 with red on top.
  const left = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#ff0000' } }).png().toBuffer()
  const src = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#0000ff' } }).composite([{ input: left, left: 0, top: 0 }]).jpeg().withMetadata({ orientation: 6 }).toBuffer()
  const at = async (b: Buffer, x: number, y: number) => { const { data, info } = await sharp(b).raw().toBuffer({ resolveWithObject: true }); const i = (y * info.width + x) * info.channels; return data[i]! > data[i + 2]! ? 'red' : 'blue' }
  const up = await renderDownload(src, { size: 2048 })
  const m = await sharp(up).metadata()
  assert.deepEqual([m.width, m.height], [200, 400])
  assert.equal(await at(up, 100, 50), 'red')
  const turned = await renderDownload(src, { size: 2048, rotation: 90 })
  assert.equal(await at(turned, 350, 100), 'red') // top goes to the right
})

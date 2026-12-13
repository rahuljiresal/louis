import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { decodeImageBase64, imageToPng, isPng } from './agent-image.ts'

const ffmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
for (const [name, codec] of [['JPEG', 'mjpeg'], ['GIF', 'gif']] as const) {
  test(`converts ${name} to PNG using the first frame`, { skip: !ffmpeg }, async () => {
    const fixture = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=32x32:d=0.2', '-frames:v', '1', '-c:v', codec, '-f', 'image2pipe', 'pipe:1'], { maxBuffer: 1_000_000 })
    assert.equal(fixture.status, 0, fixture.stderr.toString())
    const input = decodeImageBase64(fixture.stdout.toString('base64'), 512_000)
    const output = await imageToPng(input, 512_000, 512)
    assert.ok(isPng(output))
  })
}
test('converts WebP to PNG', { skip: !ffmpeg }, async () => {
  const input = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==', 'base64')
  assert.ok(isPng(await imageToPng(input, 512_000, 512)))
})
test('rejects invalid or oversized images', async () => {
  assert.throws(() => decodeImageBase64('not valid base64', 512_000))
  await assert.rejects(imageToPng(Buffer.alloc(32), 512_000, 512))
})

test('animated GIF conversion uses the first frame', { skip: !ffmpeg }, async () => {
  const gif = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x32:r=1:d=1', '-f', 'lavfi', '-i', 'color=blue:s=32x32:r=1:d=1', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[out]', '-map', '[out]', '-f', 'gif', 'pipe:1'], { maxBuffer: 1_000_000 })
  assert.equal(gif.status, 0, gif.stderr.toString())
  const png = await imageToPng(gif.stdout, 512_000, 32)
  const pixels = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: png, maxBuffer: 1_000_000 })
  assert.equal(pixels.status, 0, pixels.stderr.toString())
  assert.ok(pixels.stdout[0]! > 200 && pixels.stdout[2]! < 30, 'the first frame should be red')
  const second = await imageToPng(gif.stdout, 512_000, 32, 1)
  const secondPixels = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: second, maxBuffer: 1_000_000 })
  assert.equal(secondPixels.status, 0, secondPixels.stderr.toString())
  assert.ok(secondPixels.stdout[2]! > 150 && secondPixels.stdout[0]! < 30, 'the second frame should be blue')
})

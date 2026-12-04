import { spawn } from 'node:child_process'

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
export function isPng(bytes: Buffer): boolean { return bytes.length >= 32 && bytes.subarray(0, 8).equals(PNG) }
export function isSupportedImage(bytes: Buffer): boolean {
  return isPng(bytes)
    || (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    || (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    || (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)))
}

/** Convert a single image frame in a bounded child process; PNG is preserved as-is. */
export async function imageToPng(bytes: Buffer, maxBytes: number, maxDimension: number, frame = 0): Promise<Buffer> {
  if (bytes.length < 32 || bytes.length > maxBytes || !isSupportedImage(bytes)) throw new Error('Use a PNG, JPEG, WebP or GIF image within the size limit.')
  if (!Number.isInteger(frame) || frame < 0 || frame > 300) throw new Error('Frame index must be between 0 and 300.')
  if (isPng(bytes) && frame === 0) return bytes
  return await new Promise((resolve, reject) => {
    const args = ['-nostdin', '-v', 'error', '-max_alloc', '67108864', '-protocol_whitelist', 'pipe', '-i', 'pipe:0', '-frames:v', '1', '-vf', `select=eq(n\\,${frame}),scale=${maxDimension}:${maxDimension}:force_original_aspect_ratio=decrease`, '-f', 'image2pipe', '-c:v', 'png', 'pipe:1']
    const child = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []; let size = 0; let failed = false
    const fail = (error: Error) => { if (failed) return; failed = true; child.kill(); reject(error) }
    const timer = setTimeout(() => fail(new Error('Image conversion timed out.')), 15_000)
    child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size > maxBytes) fail(new Error('Converted image exceeds the size limit.')); else chunks.push(chunk) })
    child.stdin.on('error', () => {})
    child.stderr.resume()
    child.on('error', () => { clearTimeout(timer); fail(new Error('Image conversion requires ffmpeg.')) })
    child.on('close', code => {
      clearTimeout(timer)
      if (failed) return
      const png = Buffer.concat(chunks)
      if (code !== 0 || !isPng(png)) { reject(new Error('Could not convert the image to PNG.')); return }
      resolve(png)
    })
    child.stdin.end(bytes)
  })
}

export function decodeImageBase64(encoded: string, maxBytes: number): Buffer {
  if (!encoded || encoded.length > Math.ceil(maxBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error('Image must be valid base64 within the size limit.')
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length > maxBytes || !isSupportedImage(bytes)) throw new Error('Use a PNG, JPEG, WebP or GIF image within the size limit.')
  return bytes
}

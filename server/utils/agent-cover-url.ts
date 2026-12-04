import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { PLAYLIST_COVER_UPLOAD_MAX_BYTES } from '../../shared/myo-editor/playlistCoverCrop.ts'

// Only public addresses are eligible, including after DNS resolution. Do not follow redirects.
const blocked4 = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as Array<[string, number]>) blocked4.addSubnet(address, prefix, 'ipv4')
const global6 = new BlockList(); global6.addSubnet('2000::', 3, 'ipv6')
const blocked6 = new BlockList()
for (const [address, prefix] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as Array<[string, number]>) blocked6.addSubnet(address, prefix, 'ipv6')

export function isPublicImageAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blocked4.check(address, 'ipv4')
  if (family === 6) return global6.check(address, 'ipv6') && !blocked6.check(address, 'ipv6')
  return false
}

export async function downloadPublicCover(raw: string): Promise<Buffer> {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('Invalid cover image URL.') }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw new Error('Cover image URL must use public HTTPS on port 443 without credentials.')
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  let addresses: Array<{ address: string; family: number }>
  try { addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true, verbatim: true }) }
  catch { throw new Error('Could not resolve the cover image host.') }
  if (!addresses.length || addresses.some(item => !isPublicImageAddress(item.address))) throw new Error('Cover image host must resolve only to public addresses.')
  const selected = addresses[0]!
  return await new Promise<Buffer>((resolve, reject) => {
    const req = request(url, { method: 'GET', family: selected.family as 4 | 6, autoSelectFamily: false, headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif', 'User-Agent': 'LouisYotoCards/1.0 (+https://github.com)' }, lookup: (_host, _options, callback) => callback(null, selected.address, selected.family as 4 | 6), timeout: 15_000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`Cover image server returned HTTP ${res.statusCode}; redirects are not followed.`)); return }
      const chunks: Buffer[] = []; let length = 0
      res.on('data', (chunk: Buffer) => { length += chunk.length; if (length > PLAYLIST_COVER_UPLOAD_MAX_BYTES) { req.destroy(new Error('Cover image exceeds the 1.5 MB limit.')); return }; chunks.push(chunk) })
      res.on('error', reject)
      res.on('end', () => resolve(Buffer.concat(chunks)))
    })
    req.on('timeout', () => req.destroy(new Error('Cover image download timed out.')))
    req.on('error', reject)
    req.end()
  })
}

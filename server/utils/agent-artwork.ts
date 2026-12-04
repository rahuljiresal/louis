import type { H3Event } from 'h3'
import { PLAYLIST_COVER_UPLOAD_MAX_BYTES } from '#shared/myo-editor/playlistCoverCrop'
import { parsePlaylistArtworkSpec, randomArtworkSpec, type PlaylistArtworkSpec } from '#shared/myo-editor/playlistArtwork'
import { icon16x16FromMediaId } from '#shared/myo-editor/trackArt'
import { fetchPublicYotoIcons, fetchUserYotoIcons, uploadYotoIcon } from './yoto-icons'
import { fetchDicebearPng, uploadYotoCover } from './yoto-cover'
import { downloadPublicCover } from './agent-cover-url'
import { decodeImageBase64, imageToPng } from './agent-image'

export type AgentIcon = { mediaId: string } | { yotoiconsId: string } | { pngBase64: string } | { imageBase64: string; frame?: number } | { url: string; frame?: number }
export type AgentCover = { type: 'generated'; style?: string; seed?: string; backgroundColor?: string } | { type: 'png'; base64: string } | { type: 'image'; base64: string; frame?: number } | { type: 'url'; url: string; frame?: number }
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function decodeCoverPng(encoded: string): Buffer {
  if (!encoded || encoded.length > Math.ceil(PLAYLIST_COVER_UPLOAD_MAX_BYTES / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw new Error('Cover must be valid base64 PNG data within the 1.5 MB limit.')
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length < 32 || bytes.length > PLAYLIST_COVER_UPLOAD_MAX_BYTES || !bytes.subarray(0, 8).equals(PNG_HEADER)) throw new Error('Cover must be a PNG between 32 bytes and 1.5 MB.')
  return bytes
}

export function generatedCoverSpec(input: Extract<AgentCover, { type: 'generated' }>): PlaylistArtworkSpec {
  const random = randomArtworkSpec()
  const spec = parsePlaylistArtworkSpec({ style: input.style ?? random.style, seed: input.seed ?? random.seed, backgroundColor: input.backgroundColor ?? random.backgroundColor })
  if (!spec) throw new Error('Invalid generated artwork style, seed, or background color.')
  return spec
}

export async function prepareCover(accessToken: string, cover: AgentCover): Promise<string> {
  const input = cover.type === 'png' ? decodeCoverPng(cover.base64) : cover.type === 'image' ? decodeImageBase64(cover.base64, PLAYLIST_COVER_UPLOAD_MAX_BYTES) : cover.type === 'url' ? await downloadPublicCover(cover.url) : await fetchDicebearPng(generatedCoverSpec(cover))
  const png = await imageToPng(input, PLAYLIST_COVER_UPLOAD_MAX_BYTES, 1011, 'frame' in cover ? cover.frame ?? 0 : 0)
  if (png.length < 32 || png.length > PLAYLIST_COVER_UPLOAD_MAX_BYTES || !png.subarray(0, 8).equals(PNG_HEADER)) throw new Error('Cover must be a PNG between 32 bytes and 1.5 MB.')
  const result = await uploadYotoCover(accessToken, png)
  return result.mediaUrl
}

async function fetchYotoiconsPng(id: string): Promise<Buffer> {
  if (!/^\d{1,15}$/.test(id)) throw new Error('Invalid yotoicons.com icon ID.')
  const response = await fetch(`https://yotoicons.com/static/uploads/${id}.png`, { headers: { Accept: 'image/png', 'User-Agent': 'LouisYotoCards/1.0 (+https://github.com)' }, redirect: 'error', signal: AbortSignal.timeout(15_000) })
  if (!response.ok || !response.body) throw new Error('Could not download the icon from yotoicons.com.')
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 512_000) throw new Error('Icon exceeds the 512 KB limit.'); chunks.push(value) }
  } finally { await reader.cancel().catch(() => {}) }
  const bytes = Buffer.concat(chunks)
  if (bytes.length < 32 || !bytes.subarray(0, 8).equals(PNG_HEADER)) throw new Error('Icon is not a valid PNG.')
  return bytes
}

export async function resolveAgentIcon(event: H3Event, icon: AgentIcon): Promise<string> {
  if ('mediaId' in icon) {
    const id = icon.mediaId.trim().replace(/^yoto:#?/, '')
    if (!id) throw new Error('Icon media ID is required.')
    const [publicIcons, userIcons] = await Promise.allSettled([fetchPublicYotoIcons(event), fetchUserYotoIcons(event)])
    const icons = [...(publicIcons.status === 'fulfilled' ? publicIcons.value : []), ...(userIcons.status === 'fulfilled' ? userIcons.value : [])]
    if (!icons.some(item => item.mediaId === id)) {
      if (publicIcons.status === 'rejected' || userIcons.status === 'rejected') throw new Error('Could not verify the icon because a Yoto icon library is unavailable.')
      throw new Error('Icon was not found in this Yoto account or the public icon library.')
    }
    return icon16x16FromMediaId(id)
  }
  let bytes: Buffer
  if ('yotoiconsId' in icon) bytes = await fetchYotoiconsPng(icon.yotoiconsId)
  else if ('pngBase64' in icon) {
    try { bytes = decodeCoverPng(icon.pngBase64) }
    catch { throw new Error('Track icon must be valid base64 PNG data within the 512 KB limit.') }
  }
  else if ('imageBase64' in icon) bytes = decodeImageBase64(icon.imageBase64, 512_000)
  else bytes = await downloadPublicCover(icon.url)
  bytes = await imageToPng(bytes, 512_000, 512, 'frame' in icon ? icon.frame ?? 0 : 0)
  if (bytes.length < 32 || bytes.length > 512_000 || !bytes.subarray(0, 8).equals(PNG_HEADER)) throw new Error('Track icon must be a PNG between 32 bytes and 512 KB.')
  const uploaded = await uploadYotoIcon(event, bytes, { filename: 'track-icon.png', contentType: 'image/png', autoConvert: true })
  if (!uploaded.displayIcon?.mediaId) throw new Error('Yoto did not return an icon media ID.')
  return icon16x16FromMediaId(uploaded.displayIcon.mediaId)
}

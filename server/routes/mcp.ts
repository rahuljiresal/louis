import { EdgeFastMCP } from 'fastmcp/edge'
import { z } from 'zod'
import { sendWebResponse, toWebRequest } from 'h3'
import { extractYoutubeIdFromUrl } from '../../shared/myo-editor/youtubeUrl'
import { cardToPlaylist } from '../../shared/myo-editor/cardToPlaylist'
import { applySourceTrimAndSplit } from '../../shared/myo-editor/splitTrack'
import { sanitizeYoutubeTitle } from '../../shared/myo-editor/sanitizeYoutubeTitle'
import { applyTrackIcon } from '../../shared/myo-editor/trackArt'
import { contentChaptersFromDetail, patchCardDetailIcons } from '../../shared/myo-editor/patchCardIcon'
import { buildProvenance } from '../../shared/myo-editor/parseProvenance'
import { PLAYLIST_ARTWORK_STYLES, PLAYLIST_ARTWORK_BACKGROUNDS } from '../../shared/myo-editor/playlistArtwork'
import type { PlaylistTrack, YotoCardDetail } from '../../shared/myo-editor/types'
import { requireAgent } from '../utils/agent-auth'
import { accountSession } from '../utils/agent-store'
import { hasContentManageScope } from '../utils/yoto-auth'
import { searchYoutubeMusic } from '../utils/youtube-music-search'
import { discoverYoutubeVideos } from '../utils/youtube-discovery'
import { fetchYotoCardDetail } from '../utils/yoto-card-detail'
import { getYotoAccessToken, fetchYotoApi } from '../utils/yoto'
import { findActiveJobForCard, getJobOwner, getSaveJob, startSaveJob } from '../utils/save-jobs'
import { withCardMutation, type CardMutationLease } from '../utils/card-mutation-lock'
import { searchYotoicons } from '../utils/yotoicons'
import { fetchPublicYotoIcons, fetchUserYotoIcons, normalizeIconUrl } from '../utils/yoto-icons'
import { prepareCover, resolveAgentIcon, type AgentIcon } from '../utils/agent-artwork'
import { createOrUpdateContent } from '../utils/yoto-content'
import { mergeContentMetadata } from '../utils/yoto-metadata'

const urlsSchema = z.array(z.string().url()).min(1).max(100).describe('Ordered individual YouTube or YouTube Music video URLs.')
const iconSchema = z.union([
  z.object({ mediaId: z.string().trim().min(1).max(200) }).strict(),
  z.object({ yotoiconsId: z.string().regex(/^\d{1,15}$/) }).strict(),
  z.object({ pngBase64: z.string().min(1).max(682668).describe('Base64 PNG image bytes, maximum 512 KB.') }).strict(),
  z.object({ imageBase64: z.string().min(1).max(682668).describe('Base64 PNG, JPEG, WebP, or GIF bytes, maximum 512 KB.'), frame: z.number().int().min(0).max(300).optional().describe('Zero-based animation frame; defaults to 0.') }).strict(),
  z.object({ url: z.string().url().max(4096).describe('Public HTTPS image URL, maximum 512 KB; redirects and private addresses are rejected.'), frame: z.number().int().min(0).max(300).optional().describe('Zero-based animation frame; defaults to 0.') }).strict(),
]).describe('Use a Yoto mediaId, a yotoiconsId from search_icons, or provide a PNG, JPEG, WebP or GIF via url or imageBase64.')
const tracksSchema = z.array(z.object({ url: z.string().url(), icon: iconSchema.optional() })).min(1).max(100).describe('Ordered video URLs with optional track icons. Use this or urls, not both.')
const coverSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('generated'), style: z.enum(PLAYLIST_ARTWORK_STYLES).optional(), seed: z.string().trim().min(1).max(128).optional(), backgroundColor: z.enum(PLAYLIST_ARTWORK_BACKGROUNDS).optional() }).strict(),
  z.object({ type: z.literal('url'), url: z.string().url().max(4096).describe('Public HTTPS image URL; redirects and private network addresses are rejected.'), frame: z.number().int().min(0).max(300).optional().describe('Zero-based animation frame; defaults to 0.') }).strict(),
  z.object({ type: z.literal('image'), base64: z.string().min(1).max(2_000_000).describe('Base64 PNG, JPEG, WebP, or GIF bytes, maximum 1.5 MB.'), frame: z.number().int().min(0).max(300).optional().describe('Zero-based animation frame; defaults to 0.') }).strict(),
  z.object({ type: z.literal('png'), base64: z.string().min(1).max(2_000_000).describe('Base64-encoded PNG bytes, maximum 1.5 MB; no data URL prefix.') }).strict(),
]).describe('Generate a cover, provide a public HTTPS image URL, or provide base64 image data.')
const textResult = (value: unknown) => JSON.stringify(value, null, 2)
function contentSnapshot(detail: YotoCardDetail) { return JSON.stringify({ title: detail.title, contentVersion: detail.contentVersion, chapters: detail.chapters, metadata: detail.metadata }) }
function metadataFor(detail: YotoCardDetail, title: string, cover?: string) {
  return mergeContentMetadata(detail.metadata, { title, note: detail.metadataNote ?? detail.metadata?.note ?? buildProvenance([]).note, media: { duration: detail.metadata?.media?.duration ?? 0, fileSize: detail.metadata?.media?.fileSize ?? 0, readableFileSize: detail.metadata?.media?.readableFileSize ?? 0 }, ...(cover ? { cover: { imageL: cover } } : {}) })
}

export default defineEventHandler(async (event) => {
  const accountId = requireAgent(event)
  event.context.louisAgentAccountId = accountId
  const server = new EdgeFastMCP({ name: 'louis', version: '0.2.0' })
  async function writable() {
    if (!hasContentManageScope(accountSession(accountId)?.scope)) throw new Error('Reconnect Yoto and grant playlist editing permission.')
    return getYotoAccessToken(event)
  }
  async function withEdit<T>(cardId: string, fn: (lease: CardMutationLease) => Promise<T>): Promise<T> {
    return withCardMutation(cardId, fn)
  }
  async function ensureUnchanged(detail: YotoCardDetail, token: string) {
    const latest = await fetchYotoCardDetail(detail.cardId, token)
    if (contentSnapshot(detail) !== contentSnapshot(latest)) throw new Error('The playlist changed while preparing the update. Reload and retry.')
    if (findActiveJobForCard(detail.cardId)) throw new Error('A save is already in progress for this playlist. Wait before retrying.')
  }
  function suppliedTracks(urls?: string[], tracks?: Array<{ url: string; icon?: AgentIcon }>) {
    if ((urls && tracks) || (!urls && !tracks)) throw new Error('Provide exactly one of urls or tracks.')
    return tracks ?? urls!.map(url => ({ url }))
  }
  async function tracksFromInputs(inputs: Array<{ url: string; icon?: AgentIcon }>): Promise<PlaylistTrack[]> {
    const ids = inputs.map(({ url }) => { const id = extractYoutubeIdFromUrl(url); if (!id) throw new Error(`Unsupported YouTube video URL: ${url}`); return id })
    if (new Set(ids).size !== ids.length) throw new Error('Duplicate YouTube videos are not supported.')
    const videos = new Map<string, any>()
    for (let i = 0; i < ids.length; i += 50) {
      const result = await discoverYoutubeVideos(event, ids.slice(i, i + 50))
      for (const video of result.items) videos.set(video.id, video)
    }
    const iconCache = new Map<string, string>(); const result: PlaylistTrack[] = []
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!; const input = inputs[i]!; const v = videos.get(id)
      if (!v?.title) throw new Error(`Could not find video metadata for ${input.url}`)
      const duration = v.durationSeconds > 0 ? v.durationSeconds : undefined
      let track: PlaylistTrack = { id, youtubeId: id, title: sanitizeYoutubeTitle(v.title), subtitle: v.channelTitle || '', thumbnailUrl: v.thumbnailUrl || '', source: 'app-youtube', youtubeProvider: new URL(input.url).hostname.toLowerCase() === 'music.youtube.com' ? 'youtube-music' : 'youtube', ...(duration ? { duration } : {}) }
      if (input.icon) {
        const key = JSON.stringify(input.icon); let icon = iconCache.get(key)
        if (!icon) { icon = await resolveAgentIcon(event, input.icon); iconCache.set(key, icon) }
        track = applyTrackIcon(track, icon, '')
      }
      result.push(...(duration ? applySourceTrimAndSplit(track, null, duration) : [track]))
    }
    return result
  }
  server.addTool({ name: 'search_music', description: 'Search YouTube Music for candidate recordings. Verify each match.', parameters: z.object({ query: z.string().trim().min(1), maxResults: z.number().int().min(1).max(50).optional() }), execute: async ({ query, maxResults }) => {
    const result = await searchYoutubeMusic(event, { q: query, maxResults: maxResults ?? 12 })
    return textResult({ ...result, items: result.items.map(item => ({ ...item, url: `https://music.youtube.com/watch?v=${encodeURIComponent(item.id)}` })) })
  } })
  server.addTool({ name: 'search_icons', description: 'Find track icons from Yoto and yotoicons.com. Pass a result mediaId or yotoiconsId as the icon in create_playlist, add_track, or edit_track.', parameters: z.object({ query: z.string().trim().min(1).max(80) }), execute: async ({ query }) => {
    const [pub, mine, external] = await Promise.allSettled([fetchPublicYotoIcons(event), fetchUserYotoIcons(event), searchYotoicons(query)])
    const needle = query.toLowerCase(); const seen = new Set<string>()
    const icons = [ ...(pub.status === 'fulfilled' ? pub.value : []), ...(mine.status === 'fulfilled' ? mine.value : []) ].filter(icon => icon.mediaId && [icon.title ?? '', ...(icon.publicTags ?? [])].some(value => value.toLowerCase().includes(needle))).filter(icon => { if (seen.has(icon.mediaId)) return false; seen.add(icon.mediaId); return true }).map(icon => ({ mediaId: icon.mediaId, title: icon.title ?? '', tags: icon.publicTags ?? [], url: normalizeIconUrl(icon.url, icon.mediaId), source: 'yoto' }))
    const community = external.status === 'fulfilled' ? external.value.map(icon => ({ yotoiconsId: icon.id, title: icon.title, tags: icon.tags, url: icon.imageUrl, source: icon.source })) : []
    const unavailable = [pub, mine, external].map((value, index) => value.status === 'rejected' ? ['yoto-public', 'yoto-user', 'yotoicons'][index] : null).filter(Boolean)
    if (unavailable.length === 3) throw new Error('All icon sources are unavailable.')
    return textResult({ icons: [...icons, ...community], unavailable })
  } })
  server.addTool({ name: 'list_playlists', description: 'List the connected Yoto account’s playlists.', parameters: z.object({}), execute: async () => {
    const token = await getYotoAccessToken(event)
    const data = await fetchYotoApi<{ cards?: Array<{ cardId: string; title: string; deleted?: boolean }> }>('/content/mine', token)
    return textResult({ cards: (data.cards || []).filter(c => !c.deleted).map(c => ({ cardId: c.cardId, title: c.title })) })
  } })
  server.addTool({ name: 'get_playlist', description: 'Get a playlist and its track chapterKey/trackKey identifiers for editing icons.', parameters: z.object({ cardId: z.string().trim().min(1).max(200) }), execute: async ({ cardId }) => {
    const detail = await fetchYotoCardDetail(cardId, await getYotoAccessToken(event))
    return textResult({ cardId: detail.cardId, title: detail.title, coverUrl: detail.metadata?.cover?.imageL ?? null, tracks: detail.chapters.flatMap(chapter => chapter.tracks.map(track => ({ title: track.title, chapterKey: chapter.key, trackKey: track.trackKey, icon: track.display?.icon16x16 ?? chapter.display?.icon16x16 ?? null, duration: track.duration }))) })
  } })
  server.addTool({ name: 'create_playlist', description: 'Create a playlist from urls or tracks with optional track icons and cover. Poll get_save_job until complete. If creation is uncertain, check the library before retrying.', parameters: z.object({ title: z.string().trim().min(1).max(200), urls: urlsSchema.optional(), tracks: tracksSchema.optional(), cover: coverSchema.optional() }), execute: async ({ title, urls, tracks, cover }) => {
    const inputs = suppliedTracks(urls, tracks); const token = await writable(); const playlist = await tracksFromInputs(inputs)
    if (playlist.length > 100) throw new Error('More than 100 tracks after splitting long videos.')
    const coverImageL = cover ? await prepareCover(token, cover) : undefined
    const job = startSaveJob(event, { operation: 'create' }, playlist, title, [], { coverImageL })
    return textResult({ jobId: job.id, status: job.status })
  } })
  server.addTool({ name: 'add_track', description: 'Append urls or tracks with optional icons to a playlist. Poll get_save_job until complete.', parameters: z.object({ cardId: z.string().trim().min(1).max(200), urls: urlsSchema.optional(), tracks: tracksSchema.optional() }), execute: async ({ cardId, urls, tracks }) => withEdit(cardId, async (lease) => {
    const inputs = suppliedTracks(urls, tracks); const token = await writable(); const detail = await fetchYotoCardDetail(cardId, token)
    if (detail.feedUrl?.trim()) throw new Error('Podcast playlists cannot be edited.')
    const baseline = cardToPlaylist(detail).tracks; const added = await tracksFromInputs(inputs)
    const existing = new Set(baseline.map(t => t.youtubeId).filter(Boolean))
    if (added.some(t => existing.has(t.youtubeId))) throw new Error('A selected video is already on this playlist.')
    if (baseline.length + added.length > 100) throw new Error('More than 100 tracks after splitting long videos.')
    await ensureUnchanged(detail, token)
    const job = startSaveJob(event, { operation: 'update', cardId }, [...baseline, ...added], detail.title, baseline, { mutationLease: lease })
    return textResult({ jobId: job.id, status: job.status })
  }) })
  server.addTool({ name: 'edit_track', description: 'Change an existing track icon. Use get_playlist for chapterKey and trackKey and search_icons to find an icon.', parameters: z.object({ cardId: z.string().trim().min(1).max(200), chapterKey: z.string().trim().min(1).max(100), trackKey: z.string().trim().min(1).max(100), icon: iconSchema }), execute: async ({ cardId, chapterKey, trackKey, icon }) => withEdit(cardId, async () => {
    const token = await writable(); const detail = await fetchYotoCardDetail(cardId, token)
    if (detail.feedUrl?.trim()) throw new Error('Podcast playlists cannot be edited.')
    // Check identifiers before any icon upload.
    patchCardDetailIcons(detail, chapterKey, trackKey, 'pending', { onlyTargetTrack: true })
    const resolvedIcon = await resolveAgentIcon(event, icon)
    const chapters = patchCardDetailIcons(detail, chapterKey, trackKey, resolvedIcon, { onlyTargetTrack: true })
    await ensureUnchanged(detail, token)
    await createOrUpdateContent(token, { cardId, title: detail.title, content: { version: detail.contentVersion ?? undefined, chapters }, metadata: metadataFor(detail, detail.title) })
    return textResult({ ok: true, cardId, chapterKey, trackKey, icon: resolvedIcon })
  }) })
  server.addTool({ name: 'edit_playlist', description: 'Change the playlist title, cover artwork, or both. Supply a generated cover, public HTTPS image URL, or base64 image data.', parameters: z.object({ cardId: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(200).optional(), cover: coverSchema.optional() }), execute: async ({ cardId, title, cover }) => withEdit(cardId, async () => {
    if (!title && !cover) throw new Error('Provide a title, cover, or both.')
    const token = await writable(); const detail = await fetchYotoCardDetail(cardId, token)
    if (detail.feedUrl?.trim()) throw new Error('Podcast playlists cannot be edited.')
    const coverUrl = cover ? await prepareCover(token, cover) : undefined
    await ensureUnchanged(detail, token)
    const nextTitle = title ?? detail.title
    await createOrUpdateContent(token, { cardId, title: nextTitle, content: { version: detail.contentVersion ?? undefined, chapters: contentChaptersFromDetail(detail) }, metadata: metadataFor(detail, nextTitle, coverUrl) })
    return textResult({ ok: true, cardId, title: nextTitle, ...(coverUrl ? { coverUrl } : {}) })
  }) })
  server.addTool({ name: 'get_save_job', description: 'Check a save job. Only complete means the playlist is ready; inspect outcomeUncertain on failed creation.', parameters: z.object({ jobId: z.string().trim().min(1) }), execute: async ({ jobId }) => {
    const job = getSaveJob(jobId)
    if (!job || getJobOwner(jobId) !== accountId) throw new Error('Save job not found.')
    return textResult(job)
  } })
  return sendWebResponse(event, await server.fetch(toWebRequest(event)))
})

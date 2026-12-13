import { EdgeFastMCP } from 'fastmcp/edge'
import { z } from 'zod'
import { sendWebResponse, toWebRequest } from 'h3'
import { extractYoutubeIdFromUrl } from '../../shared/myo-editor/youtubeUrl'
import { cardToPlaylist } from '../../shared/myo-editor/cardToPlaylist'
import { applySourceTrimAndSplit } from '../../shared/myo-editor/splitTrack'
import { sanitizeYoutubeTitle } from '../../shared/myo-editor/sanitizeYoutubeTitle'
import { contentChaptersFromDetail } from '../../shared/myo-editor/patchCardIcon'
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
import { createOrUpdateContent } from '../utils/yoto-content'
import { mergeContentMetadata } from '../utils/yoto-metadata'

const urlsSchema = z.array(z.string().url()).min(1).max(100).describe('Ordered individual YouTube or YouTube Music video URLs.')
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
  async function tracksFromInputs(inputs: Array<{ url: string }>): Promise<PlaylistTrack[]> {
    const ids = inputs.map(({ url }) => { const id = extractYoutubeIdFromUrl(url); if (!id) throw new Error(`Unsupported YouTube video URL: ${url}`); return id })
    if (new Set(ids).size !== ids.length) throw new Error('Duplicate YouTube videos are not supported.')
    const videos = new Map<string, any>()
    for (let i = 0; i < ids.length; i += 50) {
      const result = await discoverYoutubeVideos(event, ids.slice(i, i + 50))
      for (const video of result.items) videos.set(video.id, video)
    }
    const result: PlaylistTrack[] = []
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!; const input = inputs[i]!; const v = videos.get(id)
      if (!v?.title) throw new Error(`Could not find video metadata for ${input.url}`)
      const duration = v.durationSeconds > 0 ? v.durationSeconds : undefined
      let track: PlaylistTrack = { id, youtubeId: id, title: sanitizeYoutubeTitle(v.title), subtitle: v.channelTitle || '', thumbnailUrl: v.thumbnailUrl || '', source: 'app-youtube', youtubeProvider: new URL(input.url).hostname.toLowerCase() === 'music.youtube.com' ? 'youtube-music' : 'youtube', ...(duration ? { duration } : {}) }
      result.push(...(duration ? applySourceTrimAndSplit(track, null, duration) : [track]))
    }
    return result
  }
  server.addTool({ name: 'search_music', description: 'Search YouTube Music for candidate recordings. Verify each match.', parameters: z.object({ query: z.string().trim().min(1), maxResults: z.number().int().min(1).max(50).optional() }), execute: async ({ query, maxResults }) => {
    const result = await searchYoutubeMusic(event, { q: query, maxResults: maxResults ?? 12 })
    return textResult({ ...result, items: result.items.map(item => ({ ...item, url: `https://music.youtube.com/watch?v=${encodeURIComponent(item.id)}` })) })
  } })
  server.addTool({ name: 'list_playlists', description: 'List the connected Yoto account’s playlists.', parameters: z.object({}), execute: async () => {
    const token = await getYotoAccessToken(event)
    const data = await fetchYotoApi<{ cards?: Array<{ cardId: string; title: string; deleted?: boolean }> }>('/content/mine', token)
    return textResult({ cards: (data.cards || []).filter(c => !c.deleted).map(c => ({ cardId: c.cardId, title: c.title })) })
  } })
  server.addTool({ name: 'get_playlist', description: 'Get a playlist and its track chapterKey/trackKey identifiers.', parameters: z.object({ cardId: z.string().trim().min(1).max(200) }), execute: async ({ cardId }) => {
    const detail = await fetchYotoCardDetail(cardId, await getYotoAccessToken(event))
    return textResult({ cardId: detail.cardId, title: detail.title, coverUrl: detail.metadata?.cover?.imageL ?? null, tracks: detail.chapters.flatMap(chapter => chapter.tracks.map(track => ({ title: track.title, chapterKey: chapter.key, trackKey: track.trackKey, icon: track.display?.icon16x16 ?? chapter.display?.icon16x16 ?? null, duration: track.duration }))) })
  } })
  server.addTool({ name: 'create_playlist', description: 'Create a playlist from YouTube URLs. Poll get_save_job until complete. If creation is uncertain, check the library before retrying.', parameters: z.object({ title: z.string().trim().min(1).max(200), urls: urlsSchema }), execute: async ({ title, urls }) => {
    await writable(); const playlist = await tracksFromInputs(urls.map(url => ({ url })))
    if (playlist.length > 100) throw new Error('More than 100 tracks after splitting long videos.')
    const job = startSaveJob(event, { operation: 'create' }, playlist, title, [])
    return textResult({ jobId: job.id, status: job.status })
  } })
  server.addTool({ name: 'add_track', description: 'Append YouTube URLs to a playlist. Poll get_save_job until complete.', parameters: z.object({ cardId: z.string().trim().min(1).max(200), urls: urlsSchema }), execute: async ({ cardId, urls }) => withEdit(cardId, async (lease) => {
    const inputs = urls.map(url => ({ url })); const token = await writable(); const detail = await fetchYotoCardDetail(cardId, token)
    if (detail.feedUrl?.trim()) throw new Error('Podcast playlists cannot be edited.')
    const baseline = cardToPlaylist(detail).tracks; const added = await tracksFromInputs(inputs)
    const existing = new Set(baseline.map(t => t.youtubeId).filter(Boolean))
    if (added.some(t => existing.has(t.youtubeId))) throw new Error('A selected video is already on this playlist.')
    if (baseline.length + added.length > 100) throw new Error('More than 100 tracks after splitting long videos.')
    await ensureUnchanged(detail, token)
    const job = startSaveJob(event, { operation: 'update', cardId }, [...baseline, ...added], detail.title, baseline, { mutationLease: lease })
    return textResult({ jobId: job.id, status: job.status })
  }) })
  server.addTool({ name: 'edit_playlist', description: 'Change the playlist title.', parameters: z.object({ cardId: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(200) }), execute: async ({ cardId, title }) => withEdit(cardId, async () => {
    const token = await writable(); const detail = await fetchYotoCardDetail(cardId, token)
    if (detail.feedUrl?.trim()) throw new Error('Podcast playlists cannot be edited.')
    await ensureUnchanged(detail, token)
    const nextTitle = title ?? detail.title
    await createOrUpdateContent(token, { cardId, title: nextTitle, content: { version: detail.contentVersion ?? undefined, chapters: contentChaptersFromDetail(detail) }, metadata: metadataFor(detail, nextTitle) })
    return textResult({ ok: true, cardId, title: nextTitle })
  }) })
  server.addTool({ name: 'get_save_job', description: 'Check a save job. Only complete means the playlist is ready; inspect outcomeUncertain on failed creation.', parameters: z.object({ jobId: z.string().trim().min(1) }), execute: async ({ jobId }) => {
    const job = getSaveJob(jobId)
    if (!job || getJobOwner(jobId) !== accountId) throw new Error('Save job not found.')
    return textResult(job)
  } })
  return sendWebResponse(event, await server.fetch(toWebRequest(event)))
})

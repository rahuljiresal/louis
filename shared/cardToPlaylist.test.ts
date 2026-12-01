import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { playlistToYotoContent } from './myo-editor/playlistToYotoContent.ts'
import { youtubeSourceLink } from './myo-editor/youtubeSource.ts'
import type { PlaylistTrack, SaveTrackAction, YotoCardDetail, YotoTrackReuseSnapshot } from './myo-editor/types.ts'

// Load the actual Nuxt card mapper in Node, including its extensionless imports.
const root = new URL('../', import.meta.url)
registerHooks({
  resolve(specifier, context, nextResolve) {
    const path = specifier.startsWith('#shared/') ? `shared/${specifier.slice(8)}`
      : specifier.startsWith('~/') ? `app/${specifier.slice(2)}` : null
    const target = path ? new URL(path, root)
      : specifier.startsWith('.') && context.parentURL?.startsWith(root.href)
        ? new URL(specifier, context.parentURL) : null
    const typescript = target ? new URL(`${target.href}.ts`) : null
    return nextResolve(target && !existsSync(target) && typescript && existsSync(typescript)
      ? typescript.href : target?.href ?? specifier, context)
  },
})
const { cardToPlaylist } = await import('../app/components/myo-editor/cardToPlaylist.ts')

describe('mixed card source links', () => {
  it('preserves native uploads, both YouTube services, and saved trims through reloading', async (t) => {
    // Only icon catalog I/O is mocked; build and reload the real saved content.
    const previousFetch = (globalThis as any).$fetch
    ;(globalThis as any).$fetch = async () => ({ icons: [] })
    t.after(() => { (globalThis as any).$fetch = previousFetch })
    const snapshot: YotoTrackReuseSnapshot = {
      trackUrl: 'yoto:#abc', type: 'audio', format: 'opus', duration: 180,
      fileSize: 1, channels: 'stereo', display: { icon16x16: null },
    }
    const playlist: PlaylistTrack[] = [
      { id: 'upload', title: 'Upload', subtitle: '', thumbnailUrl: '', source: 'yoto-upload', yotoReuse: snapshot },
      ...(['youtube', 'youtube-music'] as const).map(provider => ({
        id: provider, title: provider, subtitle: '', thumbnailUrl: '', source: 'app-youtube' as const,
        youtubeId: 'dQw4w9wgXcQ', youtubeProvider: provider, yotoReuse: snapshot,
        sourceDurationSeconds: 240, trim: { startSeconds: 30, endSeconds: 210 },
      })),
    ]
    const plan: SaveTrackAction[] = playlist.map((_, playlistIndex) => ({
      kind: 'reuse-yoto', snapshot, playlistIndex,
    }))
    const built = playlistToYotoContent('Card', playlist, plan, new Map())
    const detail: YotoCardDetail = {
      cardId: 'card', title: 'Card', contentVersion: built.contentVersion,
      metadataNote: built.note, feedUrl: null, metadata: {},
      chapters: built.chapters.map(chapter => ({
        ...chapter,
        tracks: chapter.tracks.map(track => ({ ...track, chapterKey: chapter.key, trackKey: track.key })),
      })),
    }
    const reloaded = await cardToPlaylist(detail)
    assert.deepEqual(reloaded.tracks.map(track => track.source), ['yoto-upload', 'app-youtube', 'app-youtube'])
    assert.deepEqual(reloaded.tracks.map(track => youtubeSourceLink(track)?.url ?? null), [
      null, 'https://www.youtube.com/watch?v=dQw4w9wgXcQ', 'https://music.youtube.com/watch?v=dQw4w9wgXcQ',
    ])
    assert.deepEqual(reloaded.tracks.map(track => track.sourceDurationSeconds), [undefined, 240, 240])
    assert.deepEqual(reloaded.tracks.map(track => track.trim), [
      undefined, { startSeconds: 30, endSeconds: 210 }, { startSeconds: 30, endSeconds: 210 },
    ])
  })
})

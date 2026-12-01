import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { youtubeProviderForUrl, youtubeSourceLink } from './youtubeSource.ts'
import { applySourceTrimAndSplit } from './splitTrack.ts'
import type { PlaylistTrack } from './types.ts'

const track: PlaylistTrack = {
  id: 'dQw4w9wgXcQ', title: 'Song', subtitle: '', thumbnailUrl: '', source: 'app-youtube',
}

describe('YouTube source links', () => {
  it('defaults older tracks to YouTube and uses the stored video ID for loaded rows', () => {
    assert.equal(youtubeSourceLink(track)?.url, 'https://www.youtube.com/watch?v=dQw4w9wgXcQ')
    assert.equal(youtubeSourceLink({ ...track, id: 'yoto:01:01', youtubeId: track.id })?.url,
      'https://www.youtube.com/watch?v=dQw4w9wgXcQ')
  })

  it('links music tracks to YouTube Music with the matching icon', () => {
    assert.deepEqual(youtubeSourceLink({ ...track, youtubeProvider: 'youtube-music' }), {
      url: 'https://music.youtube.com/watch?v=dQw4w9wgXcQ',
      label: 'YouTube Music', icon: '/icons/youtube-music.webp',
    })
  })

  it('keeps the original service and ID when a track is trimmed and split', () => {
    const parts = applySourceTrimAndSplit({
      ...track, youtubeId: track.id, youtubeProvider: 'youtube-music', duration: 8000,
    }, { startSeconds: 60, endSeconds: 7500 }, 8000)
    assert.ok(parts.length > 1)
    for (const part of parts) {
      assert.equal(youtubeSourceLink(part)?.url, 'https://music.youtube.com/watch?v=dQw4w9wgXcQ')
    }
  })

  it('omits links for uploads, streams, unknown sources, and missing IDs', () => {
    for (const source of ['yoto-upload', 'stream', 'unknown'] as const) {
      assert.equal(youtubeSourceLink({ ...track, source, youtubeId: track.id }), null)
    }
    assert.equal(youtubeSourceLink({ ...track, id: '', source: 'youtube-url' }), null)
  })

  it('recognizes the service from pasted URLs', () => {
    assert.equal(youtubeProviderForUrl('https://music.youtube.com/watch?v=dQw4w9wgXcQ'), 'youtube-music')
    assert.equal(youtubeProviderForUrl('https://youtu.be/dQw4w9wgXcQ'), 'youtube')
    assert.equal(youtubeProviderForUrl('https://www.youtube.com/watch?v=dQw4w9wgXcQ'), 'youtube')
    assert.equal(youtubeProviderForUrl('https://music.youtube.com.example/watch?v=dQw4w9wgXcQ'), 'youtube')
  })
})

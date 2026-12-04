import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { applyTrackIcon } from './trackArt.ts'
import { applySourceTrimAndSplit } from './splitTrack.ts'
import { playlistToYotoContent } from './playlistToYotoContent.ts'
import type { PlaylistTrack, SaveTrackAction, TranscodedAudioResult } from './types.ts'

test('requested icons survive source splitting and are included in uploaded track and chapter payloads', () => {
  const track: PlaylistTrack = { id: 'dQw4w9WgXcQ', youtubeId: 'dQw4w9WgXcQ', title: 'Song', subtitle: '', thumbnailUrl: '', source: 'app-youtube' }
  const withIcon = applyTrackIcon(track, 'yoto:#cat', '')
  const parts = applySourceTrimAndSplit(withIcon, null, 3600)
  assert.ok(parts.length > 1)
  const plan: SaveTrackAction[] = parts.map((part, playlistIndex) => ({ kind: 'extract-youtube', youtubeId: 'dQw4w9WgXcQ', playlistIndex, split: part.split }))
  const uploaded = new Map<number, TranscodedAudioResult>(parts.map((part, i) => [i, { transcodedSha256: `media${i}`, transcodedInfo: { duration: part.duration, fileSize: 100 } }]))
  const built = playlistToYotoContent('Playlist', parts, plan, uploaded)
  for (const chapter of built.chapters) {
    assert.equal(chapter.display.icon16x16, 'yoto:#cat')
    assert.equal(chapter.tracks[0]?.display?.icon16x16, 'yoto:#cat')
  }
})

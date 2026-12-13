import type { SearchProvider } from '../searchProviders.ts'
import type { PlaylistTrack } from './types.ts'
import { canTrimTrack, youtubeIdForTrack } from './trackTrim.ts'

export function youtubeProviderForUrl(value: string): SearchProvider {
  try {
    return new URL(value.trim()).hostname.toLowerCase() === 'music.youtube.com'
      ? 'youtube-music'
      : 'youtube'
  }
  catch {
    return 'youtube'
  }
}

export function youtubeSourceLink(track: PlaylistTrack) {
  if (!canTrimTrack(track)) return null
  const id = youtubeIdForTrack(track)!
  const music = track.youtubeProvider === 'youtube-music'
  return {
    url: `https://${music ? 'music.youtube.com' : 'www.youtube.com'}/watch?v=${encodeURIComponent(id)}`,
    label: music ? 'YouTube Music' : 'YouTube',
    icon: music ? '/icons/youtube-music.webp' : '/icons/youtube.webp',
  }
}

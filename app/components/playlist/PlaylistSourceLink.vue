<script setup lang="ts">
import type { PlaylistTrack } from '~/components/playlist/types'
import { youtubeSourceLink } from '#shared/myo-editor/youtubeSource'
import { splitTrackAccessibleName } from '#shared/myo-editor/splitTrack'

const props = defineProps<{ track: PlaylistTrack }>()
const source = computed(() => youtubeSourceLink(props.track))
</script>

<template>
  <a
    v-if="source"
    class="playlist-source-link"
    :href="source.url"
    target="_blank"
    rel="noopener noreferrer"
    :aria-label="`Open ${splitTrackAccessibleName(track)} on ${source.label} (opens in a new tab)`"
    :title="`Open on ${source.label}`"
    @click.stop
  >
    <img :src="source.icon" alt="" width="22" height="22" />
  </a>
</template>

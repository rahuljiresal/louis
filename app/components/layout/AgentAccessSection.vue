<script setup lang="ts">
import { useDesktopHost } from '~/composables/useDesktopHost'
const { isDesktop } = useDesktopHost()
const status = ref<{ enrolled: boolean; connected: boolean; hasToken: boolean; signedIn?: boolean }>({ enrolled: false, connected: false, hasToken: false })
const statusAvailable = ref(false)
const statusError = ref('')
const token = ref('')
const tokenInput = ref<HTMLTextAreaElement | null>(null)
const tokenCopied = ref(false)
const error = ref('')
const busy = ref(false)
const signingIn = ref(false)
const endpoint = ref('')
let signInWindow: Window | null = null
let signInTimer: number | undefined

function stopSignInTimer() {
  if (signInTimer !== undefined) window.clearInterval(signInTimer)
  signInTimer = undefined
}

function checkSignIn() {
  if (!signInWindow || signInWindow.closed) {
    stopSignInTimer()
    signInWindow = null
    signingIn.value = false
    busy.value = false
    void refresh()
    return
  }
  try {
    const url = new URL(signInWindow.location.href)
    if (url.origin !== window.location.origin) return
    const result = url.searchParams.get('agent')
    if (result !== 'connected' && result !== 'failed') return
    signInWindow.close()
    signInWindow = null
    stopSignInTimer()
    signingIn.value = false
    busy.value = false
    if (result === 'failed') error.value = 'Yoto connection failed or expired. Try connecting again.'
    void refresh()
  }
  catch {
    // The Yoto sign-in page is cross-origin until it returns to Louis.
  }
}

async function beginConnection() {
  error.value = ''
  if (isDesktop.value) {
    busy.value = true
    try { await $fetch('/api/agent/desktop-connect', { method: 'POST' }); await refresh() }
    catch { error.value = 'Connect Yoto in Louis first, with playlist editing permission.' }
    finally { busy.value = false }
    return
  }
  signInWindow = window.open('/api/agent/connect', 'louis-agent-connect', 'popup,width=520,height=720')
  if (!signInWindow) {
    error.value = 'The sign-in window was blocked. Allow pop-ups for Louis and try again.'
    return
  }
  busy.value = true
  signingIn.value = true
  stopSignInTimer()
  signInTimer = window.setInterval(checkSignIn, 500)
  signInWindow.focus()
}

function onAccessChange(event: Event) {
  const checkbox = event.target as HTMLInputElement
  // Keep the checkbox in sync with the confirmed server state during sign-in.
  checkbox.checked = status.value.connected
  if (status.value.connected) void disconnect()
  else void beginConnection()
}

function onWindowFocus() {
  if (!busy.value) void refresh()
}

async function refresh() {
  try { status.value = await $fetch('/api/agent/status'); statusAvailable.value = true; statusError.value = '' }
  catch { statusAvailable.value = false; statusError.value = 'Could not load agent access. Your agent token may still be active; check your Yoto connection and try again.' }
}
onMounted(() => {
  endpoint.value = `${window.location.origin}/mcp`
  if (new URL(window.location.href).searchParams.get('agent') === 'failed') error.value = 'Yoto connection failed or expired. Try connecting again.'
  window.addEventListener('focus', onWindowFocus)
  void refresh()
})
onUnmounted(() => {
  stopSignInTimer()
  window.removeEventListener('focus', onWindowFocus)
})
async function createToken() {
  busy.value = true; error.value = ''; token.value = ''; tokenCopied.value = false
  try { const response = await $fetch<{ token: string }>('/api/agent/token', { method: 'POST' }); token.value = response.token; await refresh() }
  catch (cause: any) {
    if (cause?.statusCode === 409) { error.value = 'An agent token is already active. Revoke it before creating another.'; await refresh() }
    else error.value = 'Could not create a token. Reconnect Yoto and try again.'
  }
  finally { busy.value = false }
}
async function copyToken() {
  tokenCopied.value = false
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) await navigator.clipboard.writeText(token.value)
    else {
      const input = tokenInput.value
      if (!input) throw new Error('Token input unavailable')
      input.focus(); input.select()
      if (!document.execCommand('copy')) throw new Error('Copy failed')
      input.setSelectionRange(0, 0)
    }
    tokenCopied.value = true
  }
  catch { error.value = 'Could not copy the token. Select it and copy it manually.' }
}
async function revoke() {
  busy.value = true; error.value = ''; token.value = ''
  try { await $fetch('/api/agent/token', { method: 'DELETE' }); await refresh() }
  catch { error.value = 'Could not revoke the token.' }
  finally { busy.value = false }
}
async function disconnect() {
  busy.value = true; error.value = ''; token.value = ''
  try { await $fetch('/api/agent/account', { method: 'DELETE' }); await refresh() }
  catch { error.value = 'Could not disconnect this account.' }
  finally { busy.value = false }
}
</script>
<template>
  <section class="prefs-projector__section">
    <label class="prefs-projector__field prefs-projector__field--row prefs-projector__field--switch">
      <span class="prefs-projector__section-title">Agent access</span>
      <span class="maru-checkbox">
        <input
          class="maru-checkbox__input"
          type="checkbox"
          :checked="status.connected"
          :disabled="busy || !statusAvailable || !status.signedIn"
          @change="onAccessChange"
        >
        <span class="maru-checkbox__box" aria-hidden="true"><span class="maru-checkbox__mark" /></span>
      </span>
    </label>
    <p class="prefs-projector__hint">{{ isDesktop ? 'Agent access uses the Yoto account connected to this desktop app.' : 'Connect your Yoto account to let an agent create and update your playlists. Other household members can connect their own account in their browser.' }}</p>
    <p v-if="statusAvailable && !status.signedIn" class="prefs-projector__hint">Sign in to Yoto to manage agent access.</p>
    <p v-if="statusAvailable" class="prefs-projector__hint">{{ status.connected ? 'Yoto account connected for agent access.' : 'Yoto account not connected for agent access.' }}</p>
    <p class="prefs-projector__hint">{{ signingIn ? 'Complete sign-in in the other window.' : 'Turning off agent access disconnects this account and revokes its agent token.' }}</p>
    <div v-if="statusAvailable && status.connected" class="prefs-projector__field">
      <p class="prefs-projector__hint">MCP endpoint: <code>{{ endpoint }}</code></p>
      <p class="prefs-projector__hint">{{ status.hasToken ? 'An agent token is active.' : 'No agent token is active.' }}</p>
      <button v-if="!status.hasToken" type="button" class="prefs-projector__label" :disabled="busy" @click="createToken">Create agent token</button>

      <p v-if="token" class="prefs-projector__hint">Copy this token now; it will not be shown again. Add it as a Bearer token in your agent’s configuration.</p>
      <textarea v-if="token" ref="tokenInput" readonly rows="2" :value="token" aria-label="Agent token" />
      <button v-if="token" type="button" class="prefs-projector__label" @click="copyToken">{{ tokenCopied ? 'Copied' : 'Copy token' }}</button>
    </div>
    <button v-if="statusAvailable && status.hasToken" type="button" class="prefs-projector__label" :disabled="busy" @click="revoke">Revoke agent token</button>
    <button v-if="statusAvailable && status.enrolled && !status.connected" type="button" class="prefs-projector__label" :disabled="busy" @click="disconnect">Remove disconnected agent account</button>
    <p v-if="statusError" role="alert">{{ statusError }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
  </section>
</template>

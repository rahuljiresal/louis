import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { connectAccount, replaceAgentToken } from '../server/utils/agent-store.ts'

test('MCP edits preserve playlist contents against simulated Yoto', { skip: !process.env.LOUIS_TEST_ARTWORK_SIMULATION }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'louis-artwork-')); process.env.LOUIS_AGENT_DATA_DIR = dir
  const account = connectAccount('fixture', { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', scope: 'user:content:manage user:icons:manage', accessExpiresAt: Date.now() + 60_000 })
  const token = replaceAgentToken(account.accountId); delete process.env.LOUIS_AGENT_DATA_DIR
  const fixture = join(dir, 'audio-fixture.m4a')
  const generate = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac', fixture], { encoding: 'utf8' })
  assert.equal(generate.status, 0, generate.stderr)
  const fakeDownloader = join(dir, 'fake-yt-dlp')
  writeFileSync(fakeDownloader, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 2099.01.01; exit 0; fi\nwhile [ -f "$FIXTURE_HOLD" ]; do sleep 0.05; done\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then shift; out="$1"; fi; shift; done\ncp "$FIXTURE_AUDIO" "$(dirname "$out")/dQw4w9WgXcQ.m4a"\n', { mode: 0o755 })
  const port = 24000 + Math.floor(Math.random() * 10000); const base = `http://127.0.0.1:${port}`
  const server = spawn(process.execPath, ['.output/server/index.mjs'], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), LOUIS_AGENT_DATA_DIR: dir, FIXTURE_AUDIO: fixture, FIXTURE_HOLD: join(dir, 'hold'), LOUIS_YOTO_CLIENT_ID: 'fixture', LOUIS_YOUTUBE_API_KEY: 'fixture', LOUIS_YTDLP_PATH: fakeDownloader, LOUIS_AUDIO_WORK_DIR: join(dir, 'audio'), NODE_USE_ENV_PROXY: '1', NO_PROXY: '127.0.0.1,localhost' }, stdio: 'ignore' })
  t.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }) })
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break } catch {} await delay(100) }
  const jwt = (sub, signature = 'signature') => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.${signature}`
  const userCookie = `yoto_access_token=${jwt('oauth-fixture-user')}`
  const otherCookie = `yoto_access_token=${jwt('different-user')}`
  assert.equal((await fetch(`${base}/api/agent/connect`, { redirect: 'manual' })).status, 401)
  const connect = await fetch(`${base}/api/agent/connect`, { redirect: 'manual', headers: { cookie: userCookie } })
  assert.equal(connect.status, 302)
  const oauthState = new URL(connect.headers.get('location')).searchParams.get('state')
  const stateCookie = connect.headers.getSetCookie().find(value => value.startsWith('louis_agent_oauth_state='))?.split(';')[0]
  assert.ok(oauthState && stateCookie)
  const callback = await fetch(`${base}/api/yoto/auth/callback?code=fixture&state=${encodeURIComponent(oauthState)}`, { redirect: 'manual', headers: { cookie: `${stateCookie}; ${userCookie}` } })
  assert.equal(callback.status, 302); assert.equal(callback.headers.get('location'), '/?agent=connected')
  assert.equal(callback.headers.getSetCookie().some(value => value.startsWith('louis_agent_management=')), false)
  assert.equal((await (await fetch(`${base}/api/agent/status`, { headers: { cookie: userCookie } })).json()).connected, true)
  assert.equal((await (await fetch(`${base}/api/agent/status`, { headers: { cookie: otherCookie } })).json()).enrolled, false)
  assert.equal((await fetch(`${base}/api/agent/token`, { method: 'POST', headers: { cookie: otherCookie, origin: base } })).status, 404)
  const forgedCookie = `yoto_access_token=${jwt('oauth-fixture-user', 'forged')}`
  assert.equal((await fetch(`${base}/api/agent/token`, { method: 'POST', headers: { cookie: forgedCookie, origin: base } })).status, 401)
  assert.equal((await fetch(`${base}/api/agent/status`, { headers: { cookie: forgedCookie } })).status, 401)
  const oauthTokenResponse = await fetch(`${base}/api/agent/token`, { method: 'POST', headers: { cookie: userCookie, origin: base } })
  assert.equal(oauthTokenResponse.status, 200)
  const oauthAgentToken = (await oauthTokenResponse.json()).token
  assert.equal((await fetch(`${base}/api/agent/token`, { method: 'POST', headers: { cookie: userCookie, origin: base } })).status, 409, 'an active token cannot be silently replaced')
  // A second browser with the same verified Yoto session sees the same agent token.
  assert.equal((await (await fetch(`${base}/api/agent/status`, { headers: { cookie: userCookie } })).json()).hasToken, true)
  const wrongStart = await fetch(`${base}/api/agent/connect`, { redirect: 'manual', headers: { cookie: otherCookie } })
  const wrongState = new URL(wrongStart.headers.get('location')).searchParams.get('state')
  const wrongStateCookie = wrongStart.headers.getSetCookie().find(value => value.startsWith('louis_agent_oauth_state='))?.split(';')[0]
  const wrongCallback = await fetch(`${base}/api/yoto/auth/callback?code=fixture&state=${encodeURIComponent(wrongState)}`, { redirect: 'manual', headers: { cookie: `${wrongStateCookie}; ${otherCookie}` } })
  assert.equal(wrongCallback.headers.get('location'), '/?agent=failed')
  assert.equal((await (await fetch(`${base}/api/agent/status`, { headers: { cookie: userCookie } })).json()).hasToken, true)
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } })
  const client = new Client({ name: 'test', version: '1.0.0' }); await client.connect(transport); t.after(() => client.close())
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result)); return JSON.parse(result.content[0].text)
  }
  const original = await call('get_playlist', { cardId: 'card1' })
  assert.equal(original.tracks[0].chapterKey, '01'); assert.equal(original.tracks[0].trackKey, '01')
  await call('edit_track', { cardId: 'cardmulti', chapterKey: '01', trackKey: '02', icon: { mediaId: 'public-cat' } })
  const multi = await call('get_playlist', { cardId: 'cardmulti' })
  assert.equal(multi.tracks[0].icon, 'yoto:#old')
  assert.equal(multi.tracks[1].icon, 'yoto:#public-cat')
  const bytes = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.alloc(32)])
  const jpeg = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=32x32:d=0.2', '-frames:v', '1', '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1'])
  assert.equal(jpeg.status, 0, jpeg.stderr.toString())
  await call('edit_track', { cardId: 'card1', chapterKey: '01', trackKey: '01', icon: { imageBase64: jpeg.stdout.toString('base64') } })
  await call('edit_playlist', { cardId: 'card1', cover: { type: 'image', base64: jpeg.stdout.toString('base64') } })
  const icons = await call('search_icons', { query: 'cat' })
  assert.ok(icons.icons.some(icon => icon.mediaId === 'public-cat'))
  assert.ok(icons.icons.some(icon => icon.yotoiconsId === '123'))
  await call('edit_track', { cardId: 'card1', chapterKey: '01', trackKey: '01', icon: { pngBase64: bytes.toString('base64') } })
  assert.equal((await call('get_playlist', { cardId: 'card1' })).tracks[0].icon, 'yoto:#community-cat')
  await call('edit_track', { cardId: 'card1', chapterKey: '01', trackKey: '01', icon: { yotoiconsId: '123' } })
  assert.equal((await call('get_playlist', { cardId: 'card1' })).tracks[0].icon, 'yoto:#community-cat')
  await call('edit_track', { cardId: 'card1', chapterKey: '01', trackKey: '01', icon: { mediaId: 'public-cat' } })
  const changed = await call('get_playlist', { cardId: 'card1' })
  assert.equal(changed.tracks[0].icon, 'yoto:#public-cat')
  await call('edit_playlist', { cardId: 'card1', title: 'New title', cover: { type: 'png', base64: bytes.toString('base64') } })
  await call('edit_playlist', { cardId: 'card1', cover: { type: 'generated', style: 'pixel-art', seed: 'fixture', backgroundColor: '0068FF' } })
  const edited = await call('get_playlist', { cardId: 'card1' })
  assert.equal(edited.title, 'New title'); assert.equal(edited.coverUrl, 'yoto:#newcover'); assert.equal(edited.tracks[0].icon, 'yoto:#public-cat')
  const missing = await client.callTool({ name: 'edit_track', arguments: { cardId: 'card1', chapterKey: 'bad', trackKey: '01', icon: { mediaId: 'public-cat' } } })
  assert.equal(missing.isError, true)
  const invalid = await client.callTool({ name: 'edit_playlist', arguments: { cardId: 'card1', cover: { type: 'png', base64: Buffer.alloc(40).toString('base64') } } })
  assert.equal(invalid.isError, true)
  const foreign = await client.callTool({ name: 'edit_track', arguments: { cardId: 'card1', chapterKey: '01', trackKey: '01', icon: { mediaId: 'unknown' } } })
  assert.equal(foreign.isError, true)
  const privateImage = await client.callTool({ name: 'edit_track', arguments: { cardId: 'card1', chapterKey: '01', trackKey: '01', icon: { url: 'https://127.0.0.1/image.png' } } })
  assert.equal(privateImage.isError, true)
  const missingImage = await client.callTool({ name: 'edit_track', arguments: { cardId: 'card1', chapterKey: '01', trackKey: '01', icon: { yotoiconsId: '999' } } })
  assert.equal(missingImage.isError, true)
  assert.equal((await call('get_playlist', { cardId: 'card1' })).coverUrl, 'yoto:#newcover')
  const badTrackIcon = await client.callTool({ name: 'add_track', arguments: { cardId: 'card1', tracks: [{ url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', icon: { mediaId: 'unknown' } }] } })
  assert.equal(badTrackIcon.isError, true)
  writeFileSync(join(dir, 'hold'), '')
  const created = await call('create_playlist', { title: 'New', tracks: [{ url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', icon: { mediaId: 'public-cat' } }], cover: { type: 'png', base64: bytes.toString('base64') } })
  assert.ok(created.jobId)
  const added = await call('add_track', { cardId: 'card1', tracks: [{ url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', icon: { mediaId: 'public-cat' } }] })
  assert.ok(added.jobId)
  const browserHeaders = { 'content-type': 'application/json', cookie: 'yoto_access_token=fixture-access; yoto_token_scope=user%3Acontent%3Amanage' }
  const browserSave = await fetch(`${base}/api/yoto/content/card1/save`, { method: 'POST', headers: browserHeaders, body: JSON.stringify({ playlist: [], cardTitle: 'Other edit' }) })
  assert.equal(browserSave.status, 409, 'browser saves must not receive an agent-owned job')
  const browserTitle = await fetch(`${base}/api/yoto/content/card1/patch-title`, { method: 'POST', headers: browserHeaders, body: JSON.stringify({ cardTitle: 'Conflicting title' }) })
  assert.equal(browserTitle.status, 409, 'browser edits must not race an agent save')
  const browserJob = await fetch(`${base}/api/yoto/jobs/${added.jobId}`, { headers: browserHeaders })
  assert.equal(browserJob.status, 401, 'agent job status remains private')
  const agentEdit = await client.callTool({ name: 'edit_playlist', arguments: { cardId: 'card1', title: 'Concurrent edit' } })
  assert.equal(agentEdit.isError, true)
  rmSync(join(dir, 'hold'))
  async function waitForJob(jobId) {
    for (let i = 0; i < 150; i++) {
      const job = await call('get_save_job', { jobId })
      if (job.status === 'complete') return job
      if (job.status === 'failed') assert.fail(`Job failed: ${job.error}`)
      await delay(100)
    }
    assert.fail('Save job timed out')
  }
  const createdJob = await waitForJob(created.jobId); assert.equal(createdJob.cardId, 'card2')
  await waitForJob(added.jobId)
  const newPlaylist = await call('get_playlist', { cardId: 'card2' })
  assert.equal(newPlaylist.coverUrl, 'yoto:#newcover'); assert.equal(newPlaylist.tracks[0].icon, 'yoto:#public-cat')
  const updatedPlaylist = await call('get_playlist', { cardId: 'card1' })
  assert.equal(updatedPlaylist.tracks.length, 2); assert.equal(updatedPlaylist.tracks[1].icon, 'yoto:#public-cat'); assert.equal(updatedPlaylist.coverUrl, 'yoto:#newcover')
  const state = await (await fetch('https://api.yotoplay.com/__mock/state')).json()
  assert.equal(state.card.metadata.author, 'Preserved author')
  assert.equal(state.card.content.chapters[0].tracks[0].trackUrl, 'yoto:#audio')
})


test('desktop agent shares its existing rotating session without exposing Yoto tokens', { skip: !process.env.LOUIS_TEST_ARTWORK_SIMULATION }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'louis-desktop-agent-'))
  const sessionFile = join(dir, 'desktop-session.json')
  const jwt = sub => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`
  const session = { accessToken: jwt('oauth-fixture-user'), refreshToken: 'desktop-refresh', scope: 'user:content:manage user:icons:manage', accessExpiresAt: Date.now() + 60_000 }
  writeFileSync(sessionFile, JSON.stringify(session))
  const port = 24000 + Math.floor(Math.random() * 10000); const base = `http://127.0.0.1:${port}`
  const server = spawn(process.execPath, ['.output/server/index.mjs'], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), LOUIS_AGENT_DATA_DIR: dir, LOUIS_YOTO_SESSION_FILE: sessionFile, LOUIS_PUBLIC_DESKTOP: 'true', LOUIS_YOTO_CLIENT_ID: 'fixture', NODE_USE_ENV_PROXY: '1', NO_PROXY: '127.0.0.1,localhost' }, stdio: 'ignore' })
  t.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }) })
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break } catch {} await delay(100) }
  const connect = await fetch(`${base}/api/agent/desktop-connect`, { method: 'POST', headers: { origin: base } })
  assert.equal(connect.status, 200)
  const issued = await fetch(`${base}/api/agent/token`, { method: 'POST', headers: { origin: base } })
  assert.equal(issued.status, 200)
  const token = (await issued.json()).token
  writeFileSync(sessionFile, JSON.stringify({ ...session, accessExpiresAt: 0 }))
  const cookies = []
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } }, fetch: async (input, init) => { const res = await fetch(input, init); cookies.push(...res.headers.getSetCookie()); return res } })
  const client = new Client({ name: 'desktop-test', version: '1.0.0' }); await client.connect(transport); t.after(() => client.close())
  const countBefore = (await (await fetch('https://api.yotoplay.com/__mock/oauth-count')).json()).count
  const [result, browserResponse] = await Promise.all([
    client.callTool({ name: 'list_playlists', arguments: {} }),
    fetch(`${base}/api/yoto/content/mine`),
  ])
  assert.ok(!result.isError, JSON.stringify(result)); assert.equal(browserResponse.status, 200)
  const countAfter = (await (await fetch('https://api.yotoplay.com/__mock/oauth-count')).json()).count
  assert.equal(countAfter - countBefore, 1, 'desktop and agent must share one refresh')
  const edit = await client.callTool({ name: 'edit_playlist', arguments: { cardId: 'card1', title: 'Desktop shared' } })
  assert.ok(!edit.isError, JSON.stringify(edit))
  assert.equal(cookies.some(value => /yoto_(access|refresh)_token/i.test(value)), false)
  const updated = JSON.parse(readFileSync(sessionFile, 'utf8'))
  assert.equal(updated.refreshToken, 'fixture-rotating-refresh')
  writeFileSync(sessionFile, JSON.stringify({ ...updated, accessToken: jwt('another-user') }))
  const mismatch = await (await fetch(`${base}/api/agent/status`)).json()
  assert.equal(mismatch.enrolled, false)
  const wrongAccount = await client.callTool({ name: 'list_playlists', arguments: {} })
  assert.equal(wrongAccount.isError, true)
})

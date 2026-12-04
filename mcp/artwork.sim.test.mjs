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
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${oauthAgentToken}` } } })
  const client = new Client({ name: 'oauth-test', version: '1.0.0' }); await client.connect(transport); t.after(() => client.close())
  assert.ok(!(await client.callTool({ name: 'list_playlists', arguments: {} })).isError)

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

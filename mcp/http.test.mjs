import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { connectAccount, replaceAgentToken, agentAccount, revokeAgentToken, deleteAccount, updateAccountSession, accountSession, markAccountDisconnected, accountStatus } from '../server/utils/agent-store.ts'

test('account tokens are isolated, hashed, replaced and revoked on disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'louis-agent-store-')); process.env.LOUIS_AGENT_DATA_DIR = dir
  try {
    const session = { accessToken: 'access', refreshToken: 'refresh', scope: 'user:content:manage', accessExpiresAt: Date.now() + 60000 }
    const alice = connectAccount('alice', session); const bob = connectAccount('bob', session)
    const token = replaceAgentToken(alice.accountId); const other = replaceAgentToken(bob.accountId)
    assert.equal(agentAccount(token), alice.accountId); assert.equal(agentAccount(other), bob.accountId)
    assert.equal(readFileSync(join(dir, 'accounts.json'), 'utf8').includes(token), false)
    const replacement = replaceAgentToken(alice.accountId)
    assert.equal(agentAccount(token), null); assert.equal(agentAccount(replacement), alice.accountId)
    revokeAgentToken(alice.accountId); assert.equal(agentAccount(replacement), null); assert.equal(agentAccount(other), bob.accountId)
    const reconnected = connectAccount('alice', session)
    assert.equal(reconnected.accountId, alice.accountId)
    const newSession = { ...session, refreshToken: 'replacement' }; connectAccount('alice', newSession)
    assert.equal(updateAccountSession(alice.accountId, session, 'refresh'), false)
    markAccountDisconnected(alice.accountId, 'refresh')
    assert.equal(accountSession(alice.accountId).refreshToken, 'replacement')
    assert.equal(accountStatus(alice.accountId).connected, true)
    assert.equal(agentAccount(other), bob.accountId)
    deleteAccount(alice.accountId)
    assert.equal(agentAccount(other), bob.accountId)
  } finally { delete process.env.LOUIS_AGENT_DATA_DIR; rmSync(dir, { recursive: true, force: true }) }
})

test('built HTTP MCP endpoint authenticates and exposes tools', { skip: !process.env.LOUIS_TEST_BUILT_SERVER }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'louis-agent-http-')); process.env.LOUIS_AGENT_DATA_DIR = dir
  const alice = connectAccount('alice', { accessToken: 'fake', refreshToken: 'fake', scope: 'user:content:manage', accessExpiresAt: Date.now() + 60000 })
  const token = replaceAgentToken(alice.accountId)
  const bob = connectAccount('bob', { accessToken: 'other', refreshToken: 'other', scope: 'user:content:manage', accessExpiresAt: Date.now() + 60000 })
  const other = replaceAgentToken(bob.accountId); delete process.env.LOUIS_AGENT_DATA_DIR
  const port = 24000 + Math.floor(Math.random() * 10000)
  const server = spawn(process.execPath, ['.output/server/index.mjs'], { env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), LOUIS_AGENT_DATA_DIR: dir, LOUIS_YOTO_CLIENT_ID: 'test' }, stdio: 'ignore' })
  t.after(() => { server.kill(); rmSync(dir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break } catch {} await delay(100) }
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401)
  const status = await fetch(`${base}/api/agent/status`)
  assert.equal((await status.json()).enrolled, false)
  const badOrigin = await fetch(`${base}/api/agent/token`, { method: 'DELETE', headers: { Origin: 'http://elsewhere.invalid' } })
  assert.equal(badOrigin.status, 403)
  assert.equal((await fetch(`${base}/api/agent/token`, { method: 'DELETE', headers: { Origin: base } })).status, 401)
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } })
  const client = new Client({ name: 'test', version: '1.0.0' }); await client.connect(transport); t.after(() => client.close())
  assert.deepEqual((await client.listTools()).tools.map(x => x.name).sort(), ['add_track', 'create_playlist', 'edit_playlist', 'edit_track', 'get_playlist', 'get_save_job', 'list_playlists', 'search_icons', 'search_music'])
  const result = await client.callTool({ name: 'get_save_job', arguments: { jobId: 'not-found' } })
  assert.equal(result.isError, true)
  const bobTransport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${other}` } } })
  const bobClient = new Client({ name: 'bob', version: '1.0.0' }); await bobClient.connect(bobTransport); t.after(() => bobClient.close())
  assert.equal((await bobClient.listTools()).tools.length, 9)
})

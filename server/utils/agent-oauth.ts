import { randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'
import { buildAuthorizeUrl, exchangeCodeForTokens, generatePkceChallenge, grantedYotoScope, getYotoAuthFlow, isYotoCookieSecure } from './yoto-auth'
import { getYotoConfig } from './yoto'
import { connectAccount } from './agent-store'
import { verifiedBrowserSubject } from './agent-auth'
const STATE_COOKIE = 'louis_agent_oauth_state'
const pending = new Map<string, { verifier?: string; expires: number; subject: string }>()
export async function beginAgentOAuth(event: H3Event) {
  const subject = await verifiedBrowserSubject(event)
  const config = getYotoConfig(event); const state = randomBytes(32).toString('base64url')
  let verifier: string | undefined; let challenge: string | undefined
  if (getYotoAuthFlow(config) === 'public-pkce') { const pkce = await generatePkceChallenge(); verifier = pkce.code_verifier; challenge = pkce.code_challenge }
  for (const [key, entry] of pending) if (entry.expires < Date.now()) pending.delete(key)
  pending.set(state, { verifier, subject, expires: Date.now() + 600_000 })
  setCookie(event, STATE_COOKIE, state, { httpOnly: true, secure: isYotoCookieSecure(), sameSite: 'lax', path: '/', maxAge: 600 })
  return sendRedirect(event, buildAuthorizeUrl(config, { state, codeChallenge: challenge }))
}
export async function finishAgentOAuth(event: H3Event, state: string, code: string, error: string): Promise<boolean> {
  const entry = pending.get(state)
  if (!entry) {
    if (state && getCookie(event, STATE_COOKIE) === state) { deleteCookie(event, STATE_COOKIE, { path: '/' }); await sendRedirect(event, '/?agent=failed'); return true }
    return false
  }
  pending.delete(state)
  const cookieState = getCookie(event, STATE_COOKIE)
  deleteCookie(event, STATE_COOKIE, { path: '/' })
  if (!state || cookieState !== state || entry.expires < Date.now() || !code || error) { await sendRedirect(event, '/?agent=failed'); return true }
  try {
    if (await verifiedBrowserSubject(event) !== entry.subject) throw new Error('Yoto account changed during connection.')
    const tokens = await exchangeCodeForTokens(getYotoConfig(event), code, entry.verifier)
    const payload = JSON.parse(Buffer.from(tokens.access_token.split('.')[1] || '', 'base64url').toString())
    if (payload.sub !== entry.subject || !tokens.refresh_token) throw new Error('Yoto did not return account identity and refresh token.')
    connectAccount(payload.sub, { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, scope: grantedYotoScope(tokens.scope), accessExpiresAt: Date.now() + Math.max(tokens.expires_in - 60, 1) * 1000 })
    await sendRedirect(event, '/?agent=connected'); return true
  } catch { await sendRedirect(event, '/?agent=failed'); return true }
}

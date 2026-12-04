import type { H3Event } from 'h3'
import { accountSession, accountSubject, accountIdForSubject, agentAccount, isDesktopSharedAccount, markAccountDisconnected, updateAccountSession, yotoSubject } from './agent-store'
import { refreshAccessTokenSingleFlight } from './yoto-auth'
import { fetchYotoApi, getYotoAccessToken, getYotoConfig, isYotoConnected } from './yoto'
import { isDesktopAuthMode } from './yoto-desktop-session'

export async function verifiedBrowserSubject(event: H3Event): Promise<string> {
  if (!isYotoConnected(event)) throw createError({ statusCode: 401, message: 'Sign in to Yoto first.' })
  const token = await getYotoAccessToken(event)
  const subject = yotoSubject(token)
  if (!subject) throw createError({ statusCode: 401, message: 'Yoto account identity unavailable.' })
  // Browser cookies are client-controlled; the Yoto API validates their token.
  if (!isDesktopAuthMode()) await fetchYotoApi('/content/mine', token)
  return subject
}
export async function requireAgentManagement(event: H3Event) {
  const id = accountIdForSubject(await verifiedBrowserSubject(event))
  if (!id) throw createError({ statusCode: 404, message: 'Connect agent access for this Yoto account first.' })
  return id
}
export function requireAgent(event: H3Event) {
  const match = /^Bearer\s+(\S+)$/i.exec(getHeader(event, 'authorization') || '')
  const id = match ? agentAccount(match[1]!) : null
  if (!id) throw createError({ statusCode: 401, message: 'Invalid or revoked agent token.' })
  return id
}
export function assertSameOrigin(event: H3Event) {
  const origin = getHeader(event, 'origin')
  if (!origin || origin !== getRequestURL(event).origin) throw createError({ statusCode: 403, message: 'Same-origin request required.' })
}
const pending = new Map<string, Promise<string>>()
export async function getAgentYotoAccessToken(event: H3Event, id: string): Promise<string> {
  if (isDesktopSharedAccount(id)) {
    if (!accountSession(id)) throw createError({ statusCode: 401, message: 'Reconnect the matching Yoto account in Louis desktop.' })
    const token = await getYotoAccessToken(event, { desktopAgent: true })
    if (!accountSession(id) || yotoSubject(token) !== accountSubject(id)) throw createError({ statusCode: 401, message: 'The desktop Yoto account changed. Reconnect agent access.' })
    return token
  }
  const existing = pending.get(id); if (existing) return existing
  const work = (async () => {
    const session = accountSession(id)
    if (!session) throw createError({ statusCode: 401, message: 'Yoto account not connected.' })
    if (session.accessToken && session.accessExpiresAt > Date.now()) return session.accessToken
    if (!session.refreshToken) { markAccountDisconnected(id); throw createError({ statusCode: 401, message: 'Reconnect this Yoto account in Louis.' }) }
    try {
      const tokens = await refreshAccessTokenSingleFlight(getYotoConfig(event), session.refreshToken)
      if (!tokens.refresh_token) { markAccountDisconnected(id, session.refreshToken); throw createError({ statusCode: 401, message: 'Yoto did not return a replacement refresh token. Reconnect this account.' }) }
      const updated = updateAccountSession(id, { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, scope: tokens.scope || session.scope, accessExpiresAt: Date.now() + Math.max(tokens.expires_in - 60, 1) * 1000 }, session.refreshToken)
      if (!updated) {
        const current = accountSession(id)
        if (current?.accessToken && current.accessExpiresAt > Date.now()) return current.accessToken
        throw createError({ statusCode: 409, message: 'Yoto account changed during refresh. Try again.' })
      }
      return tokens.access_token
    } catch (error: any) {
      if ([400, 401].includes(error?.statusCode)) { markAccountDisconnected(id, session.refreshToken); throw createError({ statusCode: 401, message: 'Yoto session expired. Reconnect this account in Louis.' }) }
      throw error
    }
  })()
  pending.set(id, work)
  try { return await work } finally { pending.delete(id) }
}

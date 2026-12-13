import { getAgentYotoAccessToken } from './agent-auth'
import type { H3Event } from 'h3'
import {
  clearYotoAuthCookies,
  decideYotoAccess,
  getAccessTokenCookie,
  getRefreshTokenCookie,
  getScopeCookie,
  refreshAccessTokenSingleFlight,
  setAccessTokenCookie,
  setRefreshTokenCookie,
  setScopeCookie,
  YOTO_API_BASE_URL,
  type YotoConfig,
  type YotoTokenResponse,
} from './yoto-auth'
import {
  clearYotoDesktopSession,
  isDesktopAuthMode,
  readYotoDesktopSession,
  writeYotoDesktopSession,
} from './yoto-desktop-session'
import { withMappedYotoLimitError } from '#shared/myo-editor/yotoMyoLimits'

export function getYotoRedirectUri(event: H3Event): string {
  const config = useRuntimeConfig(event)
  const pinned = String(config.yotoRedirectUri ?? '').trim()
  if (process.env.NODE_ENV === 'production' && pinned) {
    return pinned
  }

  const url = getRequestURL(event)
  return `${url.origin}/api/yoto/auth/callback`
}

export function getYotoConfig(event: H3Event): YotoConfig {
  const config = useRuntimeConfig(event)
  const clientId = config.yotoClientId
  const clientSecret = config.yotoClientSecret || ''
  const redirectUri = getYotoRedirectUri(event)

  if (!clientId) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Yoto API not configured. Set LOUIS_YOTO_CLIENT_ID in .env',
    })
  }

  return { clientId, clientSecret, redirectUri }
}

export function isYotoConfigured(event: H3Event): boolean {
  const config = useRuntimeConfig(event)
  return Boolean(config.yotoClientId)
}

/** True when we can still obtain an API access token (refresh or non-expired access). */
export function isYotoConnected(event: H3Event): boolean {
  const session = readYotoDesktopSession()
  if (session) {
    if (session.refreshToken) return true
    if (!session.accessToken) return false
    return Boolean(session.accessExpiresAt && Date.now() < session.accessExpiresAt)
  }
  return Boolean(getRefreshTokenCookie(event) || getAccessTokenCookie(event))
}

export function getYotoAuthScope(event: H3Event): string | undefined {
  const sessionScope = readYotoDesktopSession()?.scope?.trim()
  return sessionScope || getScopeCookie(event) || undefined
}

export async function getYotoAccessToken(event: H3Event, options?: { desktopAgent?: boolean }): Promise<string> {
  const agentId = event.context.louisAgentAccountId as string | undefined
  if (agentId && !options?.desktopAgent) return getAgentYotoAccessToken(event, agentId)
  const config = getYotoConfig(event)
  const session = readYotoDesktopSession()
  const decision = decideYotoAccess({
    cookieAccess: options?.desktopAgent ? '' : getAccessTokenCookie(event) || '',
    cookieRefresh: options?.desktopAgent ? '' : getRefreshTokenCookie(event) || '',
    sessionAccess: session?.accessToken || '',
    sessionRefresh: session?.refreshToken || '',
    sessionExpired: Boolean(session && (!session.accessExpiresAt || Date.now() >= session.accessExpiresAt)),
    preferSession: Boolean(session),
  })

  if (decision.action === 'use') return decision.accessToken

  if (decision.action === 'refresh') {
    try {
      const tokens = await refreshAccessTokenSingleFlight(config, decision.refreshToken)
      // A reconnect can replace the desktop account while a refresh is in flight.
      const current = readYotoDesktopSession()
      if (session && current?.refreshToken !== decision.refreshToken) {
        if (current?.accessToken && current.accessExpiresAt > Date.now()) return current.accessToken
        throw createError({ statusCode: 409, message: 'Yoto account changed during refresh. Try again.' })
      }
      persistRefreshedTokens(event, tokens, decision.refreshToken, options?.desktopAgent === true)
      return tokens.access_token
    }
    catch (err: unknown) {
      const e = err as { statusCode?: number }
      if (e.statusCode === 401) {
        const current = readYotoDesktopSession()
        if (session && current?.refreshToken !== decision.refreshToken) {
          if (current?.accessToken && current.accessExpiresAt > Date.now()) return current.accessToken
          throw createError({ statusCode: 409, message: 'Yoto account changed during refresh. Try again.' })
        }
        clearYotoDesktopSession()
        if (!options?.desktopAgent) clearYotoAuthCookies(event)
        throw createError({
          statusCode: 401,
          statusMessage: 'Yoto session expired. Please reconnect.',
        })
      }
      throw err
    }
  }

  if (decision.action === 'expired') {
    clearYotoDesktopSession()
    if (!options?.desktopAgent) clearYotoAuthCookies(event)
    throw createError({
      statusCode: 401,
      statusMessage: 'Yoto session expired. Please reconnect.',
    })
  }

  throw createError({
    statusCode: 401,
    statusMessage: 'Not connected to Yoto. Click Connect to sign in.',
  })
}

function persistRefreshedTokens(
  event: H3Event,
  tokens: YotoTokenResponse,
  previousRefreshToken: string,
  skipCookies = false,
) {
  if (!skipCookies) {
    setAccessTokenCookie(event, tokens.access_token, tokens.expires_in)
    if (tokens.refresh_token) setRefreshTokenCookie(event, tokens.refresh_token)
    if (tokens.scope) setScopeCookie(event, tokens.scope)
  }

  if (!isDesktopAuthMode()) return
  writeYotoDesktopSession({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || previousRefreshToken,
    scope: tokens.scope || readYotoDesktopSession()?.scope || '',
    accessExpiresAt: Date.now() + Math.max(tokens.expires_in - 60, 60) * 1000,
  })
}

export async function fetchYotoApi<T>(
  path: string,
  accessToken: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    headers?: Record<string, string>
    body?: unknown
  },
): Promise<T> {
  const url = path.startsWith('http') ? path : `${YOTO_API_BASE_URL}${path}`

  try {
    return await $fetch<T>(url, {
      method: options?.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...options?.headers,
      },
      body: options?.body,
    })
  }
  catch (err: unknown) {
    const e = err as { statusCode?: number; statusMessage?: string; message?: string }
    if (e.statusCode === 401) {
      throw createError({
        statusCode: 401,
        statusMessage: 'Yoto session expired. Please reconnect.',
      })
    }
    if (e.statusCode === 403) {
      throw createError({
        statusCode: 403,
        statusMessage: 'Yoto API access denied. Check your app scopes.',
      })
    }
    const rawMessage = e.statusMessage ?? e.message ?? 'Yoto API error'
    throw createError({
      statusCode: e.statusCode ?? 502,
      message: withMappedYotoLimitError(rawMessage),
    })
  }
}

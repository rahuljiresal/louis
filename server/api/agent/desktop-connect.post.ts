import { assertSameOrigin } from '../../utils/agent-auth'
import { connectDesktopAccount, yotoSubject } from '../../utils/agent-store'
import { isDesktopAuthMode, readYotoDesktopSession } from '../../utils/yoto-desktop-session'
import { hasContentManageScope } from '../../utils/yoto-auth'
import { getYotoAccessToken } from '../../utils/yoto'

export default defineEventHandler(async (event) => {
  assertSameOrigin(event)
  if (!isDesktopAuthMode()) throw createError({ statusCode: 404, message: 'Not found' })
  if (getRequestURL(event).hostname !== '127.0.0.1') throw createError({ statusCode: 403, message: 'Desktop agent access is available only on the local app origin.' })
  const token = await getYotoAccessToken(event)
  const session = readYotoDesktopSession()
  const subject = yotoSubject(token)
  if (!session?.refreshToken || !subject || yotoSubject(session.accessToken) !== subject || !hasContentManageScope(session.scope)) throw createError({ statusCode: 403, message: 'Connect Yoto in Louis desktop with playlist editing permission first.' })
  connectDesktopAccount(subject)
  setHeader(event, 'Cache-Control', 'no-store')
  return { ok: true }
})

import { accountStatus, replaceAgentToken } from '../../utils/agent-store'
import { assertSameOrigin, requireAgentManagement } from '../../utils/agent-auth'
export default defineEventHandler(async event => {
  assertSameOrigin(event)
  const id = await requireAgentManagement(event)
  setHeader(event, 'Cache-Control', 'no-store')
  if (accountStatus(id)?.hasToken) throw createError({ statusCode: 409, statusMessage: 'Revoke the existing agent token before creating another.' })
  return { token: replaceAgentToken(id) }
})

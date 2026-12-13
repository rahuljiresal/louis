import { deleteAccount } from '../../utils/agent-store'
import { assertSameOrigin, requireAgentManagement } from '../../utils/agent-auth'
export default defineEventHandler(async event => {
  assertSameOrigin(event)
  deleteAccount(await requireAgentManagement(event))
  deleteCookie(event, { path: '/' })
  return { ok: true }
})

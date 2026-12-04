import { replaceAgentToken } from '../../utils/agent-store'
import { assertSameOrigin, requireAgentManagement } from '../../utils/agent-auth'
export default defineEventHandler(async event => { assertSameOrigin(event); const id = await requireAgentManagement(event); setHeader(event, 'Cache-Control', 'no-store'); return { token: replaceAgentToken(id) } })

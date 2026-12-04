import { revokeAgentToken } from '../../utils/agent-store'
import { assertSameOrigin, requireAgentManagement } from '../../utils/agent-auth'
export default defineEventHandler(async event => { assertSameOrigin(event); revokeAgentToken(await requireAgentManagement(event)); return { ok: true } })

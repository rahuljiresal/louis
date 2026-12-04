import { beginAgentOAuth } from '../../utils/agent-oauth'
export default defineEventHandler(event => beginAgentOAuth(event))

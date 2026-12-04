import { accountIdForSubject, accountStatus } from '../../utils/agent-store'
import { verifiedBrowserSubject } from '../../utils/agent-auth'
import { isYotoConnected } from '../../utils/yoto'
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  if (!isYotoConnected(event)) return { enrolled: false, connected: false, hasToken: false, signedIn: false }
  const id = accountIdForSubject(await verifiedBrowserSubject(event))
  return id ? { ...accountStatus(id), signedIn: true } : { enrolled: false, connected: false, hasToken: false, signedIn: true }
})

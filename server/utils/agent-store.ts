import { readYotoDesktopSession } from './yoto-desktop-session.ts'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface AgentSession { accessToken: string; refreshToken: string; scope: string; accessExpiresAt: number }
interface Account { id: string; subject: string; session: AgentSession; agentHash: string; needsReconnect?: boolean; desktopShared?: boolean }
interface Store { version: 1; accounts: Account[] }
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
export function yotoSubject(accessToken: string): string | null {
  try { const payload = JSON.parse(Buffer.from(accessToken.split('.')[1] || '', 'base64url').toString()); return typeof payload.sub === 'string' && payload.sub ? payload.sub : null }
  catch { return null }
}

function matches(a: string, b: string) { return !!a && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b)) }
export function agentStorePath() {
  const configured = process.env.LOUIS_AGENT_DATA_DIR?.trim()
  return join(configured || join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'louis', 'agent-access'), 'accounts.json')
}
function read(): Store {
  const file = agentStorePath()
  if (!existsSync(file)) return { version: 1, accounts: [] }
  const data = JSON.parse(readFileSync(file, 'utf8')) as Store
  if (data.version !== 1 || !Array.isArray(data.accounts)) throw new Error('Invalid agent account store')
  return data
}
function write(data: Store) {
  for (const account of data.accounts) { delete (account as any).managementHash; delete (account as any).managementHashes }
  const file = agentStorePath(); const dir = dirname(file)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomUUID()}.tmp`
  try { writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' }); renameSync(temp, file); chmodSync(file, 0o600) }
  catch (e) { try { unlinkSync(temp) } catch {} throw e }
}
export function connectAccount(subject: string, session: AgentSession) {
  const db = read(); let account = db.accounts.find(a => a.subject === subject)
  if (!account) { account = { id: randomUUID(), subject, session, agentHash: '' }; db.accounts.push(account) }
  account.session = session; account.desktopShared = false; account.needsReconnect = false
  write(db)
  return { accountId: account.id }
}
export function agentAccount(token: string): string | null {
  if (!token) return null; return read().accounts.find(a => matches(a.agentHash, hash(token)))?.id || null
}
export function replaceAgentToken(accountId: string): string {
  const db = read(); const a = db.accounts.find(x => x.id === accountId); if (!a) throw new Error('Account not found')
  const token = secret(); a.agentHash = hash(token); write(db); return token
}
export function revokeAgentToken(accountId: string) { const db = read(); const a = db.accounts.find(x => x.id === accountId); if (!a) throw new Error('Account not found'); a.agentHash = ''; write(db) }
export function accountIdForSubject(subject: string) { return read().accounts.find(x => x.subject === subject)?.id || null }
export function accountSubject(accountId: string) { return read().accounts.find(x => x.id === accountId)?.subject || null }
export function isDesktopSharedAccount(accountId: string) { return read().accounts.find(x => x.id === accountId)?.desktopShared === true }
export function accountSession(accountId: string): AgentSession | null {
  const account = read().accounts.find(x => x.id === accountId)
  if (!account) return null
  if (!account.desktopShared) return account.session
  const session = readYotoDesktopSession()
  return session && yotoSubject(session.accessToken) === account.subject ? session : null
}
export function accountStatus(accountId: string) {
  const a = read().accounts.find(x => x.id === accountId)
  return a ? { enrolled: true, connected: !a.needsReconnect && (!a.desktopShared || Boolean(accountSession(accountId))), hasToken: !!a.agentHash } : null
}
export function connectDesktopAccount(subject: string) {
  const db = read(); let account = db.accounts.find(a => a.subject === subject)
  if (!account) { account = { id: randomUUID(), subject, session: { accessToken: '', refreshToken: '', scope: '', accessExpiresAt: 0 }, agentHash: '' }; db.accounts.push(account) }
  account.desktopShared = true; account.session = { accessToken: '', refreshToken: '', scope: '', accessExpiresAt: 0 }; account.needsReconnect = false
  write(db)
  return { accountId: account.id }
}
export function updateAccountSession(accountId: string, session: AgentSession, previousRefreshToken?: string) { const db = read(); const a = db.accounts.find(x => x.id === accountId); if (!a) throw new Error('Account not found'); if (previousRefreshToken && a.session.refreshToken !== previousRefreshToken) return false; a.session = session; a.needsReconnect = false; write(db); return true }
export function markAccountDisconnected(accountId: string, previousRefreshToken?: string) { const db = read(); const a = db.accounts.find(x => x.id === accountId); if (a && (!previousRefreshToken || a.session.refreshToken === previousRefreshToken)) { a.needsReconnect = true; write(db) } }
export function deleteAccount(accountId: string) { const db = read(); db.accounts = db.accounts.filter(a => a.id !== accountId); write(db) }

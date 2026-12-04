import { createError } from 'h3'

/** Process-local per-card exclusion shared by UI edits and background saves. */
export interface CardMutationLease {
  readonly cardId: string
  retain(): void
  release(): void
}
const active = new Map<string, CardMutationLease>()

export function acquireCardMutation(cardId: string): CardMutationLease {
  if (active.has(cardId)) {
    throw createError({ statusCode: 409, statusMessage: 'This playlist is being saved or edited. Wait for it to finish, then try again.' })
  }
  let references = 1
  const lease: CardMutationLease = {
    cardId,
    retain() {
      if (active.get(cardId) !== lease || references <= 0) throw new Error('Cannot retain an inactive playlist edit.')
      references++
    },
    release() {
      if (references <= 0) return
      references--
      if (references === 0 && active.get(cardId) === lease) active.delete(cardId)
    },
  }
  active.set(cardId, lease)
  return lease
}

export function ownsCardMutation(cardId: string, lease: CardMutationLease): boolean {
  return active.get(cardId) === lease
}

export async function withCardMutation<T>(cardId: string, fn: (lease: CardMutationLease) => Promise<T>): Promise<T> {
  const lease = acquireCardMutation(cardId)
  try { return await fn(lease) }
  finally { lease.release() }
}

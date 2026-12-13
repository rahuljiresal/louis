import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acquireCardMutation, ownsCardMutation, withCardMutation } from './card-mutation-lock.ts'

test('playlist mutations exclude concurrent writers and release after completion or error', async () => {
  let unblock!: () => void
  const gate = new Promise<void>(resolve => { unblock = resolve })
  const pending = withCardMutation('lock-card-a', async () => { await gate })
  await assert.rejects(withCardMutation('lock-card-a', async () => {}), { statusCode: 409 })
  await withCardMutation('lock-card-b', async () => {})
  unblock(); await pending
  await assert.rejects(withCardMutation('lock-card-a', async () => { throw new Error('failure') }), /failure/)
  await withCardMutation('lock-card-a', async () => {})
})

test('a retained lease protects a background save after the initiating edit returns', async () => {
  let savedLease: ReturnType<typeof acquireCardMutation> | undefined
  await withCardMutation('lock-card-transfer', async (lease) => { lease.retain(); savedLease = lease })
  assert.ok(savedLease && ownsCardMutation('lock-card-transfer', savedLease))
  assert.throws(() => acquireCardMutation('lock-card-transfer'), { statusCode: 409 })
  savedLease!.release()
  const next = acquireCardMutation('lock-card-transfer'); next.release()
})

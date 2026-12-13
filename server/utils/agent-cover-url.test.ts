import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import { downloadPublicCover, isPublicImageAddress } from './agent-cover-url.ts'

describe('agent cover URL network protection', () => {
  it('rejects private, special, and IPv4-mapped addresses', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '2001:db8::1', '2002::1']) assert.equal(isPublicImageAddress(address), false, address)
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicImageAddress(address), true, address)
  })
  it('rejects local and unsafe URLs before opening a socket', async () => {
    for (const url of ['http://example.com/a.png', 'https://127.0.0.1/a.png', 'https://169.254.169.254/a.png', 'https://example.com:444/a.png', 'https://user:password@example.com/a.png']) await assert.rejects(downloadPublicCover(url))
  })
})

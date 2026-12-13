import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseYotoiconsHtml, searchYotoicons } from './yotoicons.ts'

describe('parseYotoiconsHtml', () => {
  it('extracts icons from populate_icon_modal calls', () => {
    const html = `
      <div class="icon" onclick="populate_icon_modal('12583', 'animals', 'Grannies Bingo', 'Bluey Book Reads', 'curiouscat', '9556');">
        <img src="/static/uploads/12583.png">
      </div>
      <div class="icon" onclick="populate_icon_modal('8703', 'animals', 'gruffalo', 'Julia Donaldson', 'curiouscat', '5072');">
    `
    const icons = parseYotoiconsHtml(html)
    assert.equal(icons.length, 2)
    assert.equal(icons[0]!.id, '12583')
    assert.equal(icons[0]!.source, 'yotoicons')
    assert.equal(icons[0]!.author, 'curiouscat')
    assert.equal(icons[0]!.imageUrl, 'https://yotoicons.com/static/uploads/12583.png')
    assert.ok(icons[0]!.tags.includes('animals'))
  })
})


describe('searchYotoicons', () => {
  it('aborts a stalled community search', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (_input, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal
      if (signal?.aborted) reject(signal.reason)
      else signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    try { await assert.rejects(searchYotoicons('cat', { timeoutMs: 10 })) }
    finally { globalThis.fetch = originalFetch }
  })
})

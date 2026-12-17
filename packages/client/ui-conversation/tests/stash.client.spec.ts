import { describe, expect, it } from 'vitest'
import { pushStash, readStash, STASH_LIMIT, writeStash, type StashedDraft } from '../src/client/stash.ts'

const entry = (text: string): StashedDraft => ({ snapshot: { text, references: [] }, attachments: [] })

function storage() {
  const backing = new Map<string, string>()
  return {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) },
  }
}

describe('prompt stash', () => {
  it('round-trips snapshots and rejects malformed storage', () => {
    const store = storage()
    expect(readStash(store)).toEqual([])
    writeStash(store, [entry('one'), entry('two')])
    expect(readStash(store).map(item => item.snapshot.text)).toEqual(['one', 'two'])
    store.setItem('ocean.prompt-stash.v1', '{')
    expect(readStash(store)).toEqual([])
    store.setItem('ocean.prompt-stash.v1', JSON.stringify([{ snapshot: 'bad', attachments: [] }]))
    expect(readStash(store)).toEqual([])
    store.setItem('ocean.prompt-stash.v1', JSON.stringify([{ snapshot: { text: 'ok' } }]))
    expect(readStash(store)).toEqual([])
  })

  it('pushes newest last and evicts beyond the cap', () => {
    let entries: StashedDraft[] = []
    for (let at = 0; at < STASH_LIMIT + 1; at += 1) entries = pushStash(entries, entry(String(at)))
    expect(entries).toHaveLength(STASH_LIMIT)
    expect(entries[0]?.snapshot.text).toBe('1')
    expect(entries.at(-1)?.snapshot.text).toBe(String(STASH_LIMIT))
  })
})

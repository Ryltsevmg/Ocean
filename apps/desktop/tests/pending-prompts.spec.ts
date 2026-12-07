import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DesktopPendingPrompts } from '../src/pending-prompts.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

const editor = (text: string) => JSON.stringify({ text, references: [] })
const prompt = {
  requestId: '../request', mode: 'queue', draft: editor('original'),
  content: [{ type: 'file', receiptId: 'staged' }, { type: 'text', text: 'original' }],
}

it.each([true, false])('restores only the intended Host and Session, preserving a newer draft after delayed acknowledgement (protected=%s)', async (protectedStore) => {
  const root = await mkdtemp(join(tmpdir(), 'ocean-pending-prompt-'))
  roots.push(root)
  const reopen = () => new DesktopPendingPrompts(root, {
    encryptString: s => Buffer.from(s).reverse(), decryptString: b => Buffer.from(b).reverse().toString(),
    getSelectedStorageBackend: () => '', isEncryptionAvailable: () => protectedStore,
  }, () => protectedStore)
  const store = reopen()
  const local = 'local:/profile-a'
  const remote = 'remote:machine-b'
  const id = '../session'
  await store.put(local, id, prompt)
  await store.put(remote, id, { ...prompt, mode: 'steer' })
  const firstEdit = randomUUID()
  await store.writeDraft(remote, id, editor('edited before reconnect'), { revision: firstEdit })
  expect(await reopen().list(remote, id)).toEqual([{ ...prompt, mode: 'steer' }])
  expect(await reopen().list(local, id)).toEqual([prompt])
  expect(await reopen().list('local:/profile-b', id)).toEqual([])
  expect(await reopen().list(remote, 'other')).toEqual([])
  await reopen().remove(remote, id, prompt.requestId)
  expect(await reopen().readDraft(remote, id)).toEqual({ value: editor('edited before reconnect'), revision: firstEdit })
  expect(await reopen().list(remote, id)).toEqual([])
  await reopen().put(remote, id, { ...prompt, draft: editor('edited before reconnect') })
  const secondEdit = randomUUID()
  await reopen().writeDraft(remote, id, editor('changed'), { revision: randomUUID() })
  await reopen().writeDraft(remote, id, editor('edited before reconnect'), { revision: secondEdit })
  await reopen().writeDraft(remote, id, null, { revision: randomUUID(), expected: firstEdit })
  expect(await reopen().readDraft(remote, id)).toEqual({ value: editor('edited before reconnect'), revision: secondEdit })
  const oldFile = (await readdir(root, { recursive: true })).find(file => basename(file) === 'draft')!
  await reopen().writeDraft(remote, id, null, { revision: randomUUID(), expected: secondEdit })
  expect(await reopen().readDraft(remote, id)).toBeNull()
  await writeFile(join(root, oldFile), Buffer.concat([Buffer.from([0]), Buffer.from(editor('older file'))]))
  expect(await reopen().readDraft(remote, id)).toEqual({ value: editor('older file'), revision: null })
  await reopen().writeDraft(remote, id, editor('edited older file'), { revision: firstEdit, expected: null })
  expect(await reopen().readDraft(remote, id)).toEqual({ value: editor('edited older file'), revision: firstEdit })
  const files = (await readdir(root, { recursive: true })).filter(file => file.endsWith('.prompt'))
  expect(files).toHaveLength(2)
  for (const file of files) {
    const path = join(root, file)
    expect((await readFile(path))[0]).toBe(Number(protectedStore))
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
  }
  await reopen().forget(remote)
  expect(await reopen().list(remote, id)).toEqual([])
  expect(await reopen().list(local, id)).toEqual([prompt])
  await expect(store.put(remote, id, { ...prompt, token: 'not-accepted' })).rejects.toThrow('Invalid saved Desktop prompt')
  await expect(store.put(remote, id, { ...prompt, content: [{ type: 'image', data: 'not-accepted' }] })).rejects.toThrow('Invalid saved Desktop prompt')
})

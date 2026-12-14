import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Config } from '../src/config.ts'
import { inspectRuntime } from '../src/runtime.ts'

it.each(['int8', 'fp32'] as const)('reports an empty %s cache before the first model download', async (precision) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'sensevoice-cache-'))
  try {
    const config = Config({ dataRoot, precision })
    await expect(inspectRuntime(config, new AbortController().signal)).resolves.toBeUndefined()
  } finally {
    await rmdir(dataRoot)
  }
})

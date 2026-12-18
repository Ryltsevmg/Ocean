/** The Linux helper stays owned by one Agent and never retries uncertain actions. */
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { createLinuxChannel } from '../src/channel.ts'
import type { NativeClientConfig } from '@ocean/ocean-cua/native-client'
import type { SubprocessHandle, SubprocessRuntime } from '@ocean/ocean-subprocess'

const config: NativeClientConfig = { helperPath: '/test/helper.py', cwd: '/', timeoutMs: 1000, connectTimeoutMs: 1000,
  screenshotTimeoutMs: 1000, axTimeoutMs: 1000, maxRequestBytes: 1024, maxResponseBytes: 4096,
  graceMs: 100, textEventIntervalMs: 0, maxClickHoldMs: 0 }
function fixture(sessionId?: string, exited = true) {
  const done = Promise.withResolvers<{ exitCode: number | null; signal: NodeJS.Signals | null }>()
  const stdin = new PassThrough(), stdout = new PassThrough()
  const terminate = vi.fn(() => { done.resolve({ exitCode: null, signal: 'SIGTERM' }) })
  const waitForExit = vi.fn(async () => exited)
  const handle: SubprocessHandle = {
    stdin, stdout, stderr: undefined, control: undefined, collected: {}, done: done.promise, terminate, waitForExit,
  }
  const spawn = vi.fn<SubprocessRuntime['spawn']>(() => handle)
  const channel = createLinuxChannel('/usr/bin/python', sessionId)({ subprocess: { spawn } }, config)
  return { channel, spawn, terminate, done, stdin, waitForExit }
}
it('launches isolated system Python without a shell and bounds native output', async () => {
  const f = fixture()
  expect(f.spawn.mock.calls[0]?.[0]).toMatchObject({ argv: ['/usr/bin/python', '-I', '/test/helper.py', '--max-request-bytes', '1024', '--max-response-bytes', '4096'], cwd: '/' })
  f.done.resolve({ exitCode: 0, signal: null })
  await f.channel.waitForClose()
})
it('cancellation terminates the connection rather than claiming an action was undone', async () => {
  const f = fixture()
  f.channel.stdin.write('{"type":"cancel","id":"pending"}\n')
  await expect(f.channel.done).rejects.toThrow('NATIVE_EXITED')
  expect(f.terminate).toHaveBeenCalledTimes(1)
})
it('close joins process termination and is idempotent', async () => {
  const f = fixture()
  f.channel.close(); f.channel.close()
  await f.channel.waitForClose()
  expect(f.terminate).toHaveBeenCalledTimes(1)
})

it('passes only an explicitly configured logind session binding', async () => {
  const f = fixture('c2')
  expect(f.spawn.mock.calls[0]?.[0].argv.slice(-2)).toEqual(['--session-id', 'c2'])
  f.done.resolve({ exitCode: 0, signal: null })
  await f.channel.waitForClose()
})

it('forwards ordinary requests and rejects malformed input or writes after close', async () => {
  const f = fixture()
  const received: string[] = []
  f.stdin.on('data', (chunk: Buffer) => { received.push(chunk.toString()) })
  f.channel.stdin.on('error', () => {})
  const write = (value: string) => new Promise<Error | undefined>((resolve) => {
    f.channel.stdin.write(value, (error) => { resolve(error ?? undefined) })
  })
  expect(await write('{"id":"1","method":"listApps"}\n')).toBeUndefined()
  for (const message of ['2', 'null', '{}', '{"type":"other"}']) {
    expect(await write(`${message}\n`)).toBeUndefined()
  }
  expect(received).toEqual(['{"id":"1","method":"listApps"}\n', '2\n', 'null\n', '{}\n', '{"type":"other"}\n'])
  f.channel.close()
  expect(await write('{"id":"2","method":"listApps"}\n')).toMatchObject({ code: 'NATIVE_CLOSED' })
  const malformed = fixture()
  malformed.channel.stdin.on('error', () => {})
  const failure = await new Promise<Error | undefined>((resolve) => {
    malformed.channel.stdin.write('not json', (error) => { resolve(error ?? undefined) })
  })
  expect(failure).toBeInstanceOf(SyntaxError)
})

it('reports non-Error write failures and helper input stream errors', async () => {
  const first = fixture()
  first.channel.stdin.on('error', () => {})
  const writeError = vi.spyOn(first.stdin, 'write').mockImplementationOnce(() => { throw 'pipe refused' })
  const error = await new Promise<Error | undefined>((resolve) => {
    first.channel.stdin.write('{"id":"1","method":"listApps"}\n', (failure) => { resolve(failure ?? undefined) })
  })
  writeError.mockRestore()
  expect(error?.message).toBe('pipe refused')
  const second = fixture()
  second.channel.stdin.on('error', () => {})
  second.stdin.emit('error', new Error('broken pipe'))
  expect(second.terminate).toHaveBeenCalledOnce()
  expect(second.channel.stdin.destroyed).toBe(true)
})

it('reports a helper that does not release its managed process range', async () => {
  const f = fixture(undefined, false)
  f.done.resolve({ exitCode: 0, signal: null })
  await expect(f.channel.waitForClose()).rejects.toMatchObject({ code: 'NATIVE_CLEANUP' })
})

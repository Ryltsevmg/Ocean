/**
 * `SandboxedFileSystem`: the sandbox-enforcing implementation of the
 * `@ocean/ocean-fs` Service Definition. It extends `LocalFileSystem` so all
 * text-storage mechanics — resolve, stat, read/stream, list, the atomic
 * write and the read-match-write edit critical section — are the local
 * implementation's, verbatim; this package adds only the per-call POLICY fence
 * on mutations. The Host-owned credential store and run directory are
 * unavailable through this filesystem's read and mutation operations.
 *
 * The fence is a policy check in TRUSTED code over a MODEL-CONTROLLED path,
 * NOT a kernel boundary — the operations are the seam's own (open, rename),
 * and only the target path is untrusted, so canonicalize-then-contain is the
 * complete answer to this surface. This is containment, not a security
 * boundary; kernel-grade isolation of untrusted CODE stays `ctx.shell`'s job
 * (`@ocean/ocean-bash-sandbox`). The residual
 * TOCTOU (an ancestor symlink swapped between the containment re-check and the
 * syscall) is narrowed by re-canonicalizing immediately before delegating and
 * is accepted for this threat model.
 *
 * Per-call policy: `read-only` denies every mutation; `workspace-write` allows
 * a mutation only when the target canonicalizes under the policy's workspace
 * root, an explicit additional writable root, or a platform temp area from the
 * shared `writableRoots` policy; `danger-full-access` delegates unfenced. A
 * denial throws the structured `FS_SANDBOX_DENIED`.
 *
 * @module @ocean/ocean-fs-sandbox
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@ocean/ocean-fs-local'
import type { Config as LocalConfig } from '@ocean/ocean-fs-local'
import { FsError } from '@ocean/ocean-fs'
import type { FsDeleteOutcome, FsMoveOutcome, FsEditOutcome, FsEditRequest, FsTarget, FsVersion, FsWriteIntent, FsWriteOutcome } from '@ocean/ocean-fs'
import { writableRoots } from '@ocean/ocean-sandbox'
import type { SandboxExecutionPolicy, SandboxMode } from '@ocean/ocean-sandbox'
import type {} from '@ocean/ocean-sandbox-policy'
import { isPathUnder } from './containment.ts'

/**
 * The harness home, resolved like `@ocean/ocean-home-paths`:
 * `$OCEAN_HOME`, then `$DSH_HOME`, else `~/.ocean`.
 * @returns the harness home path.
 */
function harnessHomePath(): string {
  return process.env['OCEAN_HOME']?.trim() || process.env['DSH_HOME']?.trim() || join(homedir(), '.ocean')
}

/**
 * Plugin config: the local backend's knobs verbatim (`cwd` resolution default
 * and `diffBasisMaxBytes` overwrite-presentation bound). The sandbox default
 * (mode + `workspace-write` fallback root) is NOT here — `ctx.sandboxPolicy`
 * resolves each calling session for every enforcing capability.
 */
export type Config = LocalConfig

/**
 * Sandbox-enforcing filesystem backend. Registers as `ctx.fs` (loading it
 * INSTEAD OF `ocean-fs-local`, together with a `ctx.sandboxPolicy`, is the whole
 * swap — the model-facing tools are untouched). Its configured default mode is
 * the capability fact exposed by {@link sandboxMode}; `ocean-tool-fs` resolves
 * each session's mode and cwd into a policy for every mutation, while an
 * approved escalation may stamp a strictly wider mode for one call.
 */
export class SandboxedFileSystem extends LocalFileSystem {
  static inject = ['sandboxPolicy']

  private readonly defaultMode: SandboxMode
  private readonly privateRoots: readonly string[]
  constructor(ctx: Context, config: Config) {
    super(ctx, config)
    this.defaultMode = ctx.sandboxPolicy.defaultMode
    const home = harnessHomePath()
    this.privateRoots = [join(home, '.credentials.yaml'), join(home, 'run')]
  }

  /**
   * Refuse content access to Host-owned paths regardless of sandbox mode.
   * Confined shell processes see the kernel sandbox, not this check.
   * @param target - the resolved operation target.
   * @param operation - action to name in the refusal.
   */
  private async assertPublicPath(target: FsTarget, operation: 'read' | 'write'): Promise<void> {
    for (const root of this.privateRoots) {
      if (await isPathUnder(target.targetKey, root)) {
        throw new FsError(`cannot ${operation} "${target.displayPath}": file access denied under the Host-private path policy`, 'FS_SANDBOX_DENIED')
      }
    }
  }

  /**
   * Fence the read, then delegate to the inherited text read.
   * @param target - the resolved target to read.
   * @param signal - aborts the read.
   * @returns the decoded file content.
   */
  override async readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    await this.assertPublicPath(target, 'read')
    return await super.readText(target, signal)
  }

  /**
   * Fence a streamed read before returning the iterator.
   * @param target - the resolved target to read.
   * @param signal - aborts the read.
   * @returns the decoded file chunks.
   */
  override async streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    await this.assertPublicPath(target, 'read')
    return await super.streamText(target, signal)
  }

  /**
   * Fence the read, then delegate to the inherited bounded byte read.
   * @param target - the resolved target to read.
   * @param signal - aborts the read.
   * @param maxBytes - inclusive byte cap on the complete content.
   * @returns the raw file content.
   */
  override async readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    await this.assertPublicPath(target, 'read')
    return await super.readBytes(target, signal, maxBytes)
  }

  /**
   * Fence the read, then delegate to the inherited byte-window read.
   * @param target - the resolved target to read.
   * @param range - offset and length of the requested window.
   * @param signal - aborts the read.
   * @returns the window's bytes.
   */
  override async readByteRange(target: FsTarget, range: { offset: number; length: number }, signal?: AbortSignal): Promise<Uint8Array> {
    await this.assertPublicPath(target, 'read')
    return await super.readByteRange(target, range, signal)
  }

  /** The deployment default mode — the capability fact the tool layer reads to advertise escalation. */
  override get sandboxMode(): SandboxMode {
    return this.defaultMode
  }

  /**
   * Fence the write by the per-call policy, then delegate to the inherited
   * atomic write. See {@link checkedTarget}.
   * @param target - the resolved target to write.
   * @param content - the full new file content.
   * @param expected - the write intent guarding the write; omit for unconditional.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root; omit to use
   *   the deployment fallback.
   * @returns the write outcome from the inherited backend.
   */
  override async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    return super.writeText(await this.checkedTarget(target, sandboxPolicy), content, expected, signal)
  }

  /**
   * Fence the edit by the per-call policy, then delegate to the inherited
   * atomic edit. See {@link checkedTarget}.
   * @param target - the resolved target to edit.
   * @param edit - the literal search/replace request.
   * @param expected - the version guard; omit for an unconditional edit.
   * @param signal - aborts before atomic publication takes effect.
   * @param sandboxPolicy - the per-call mode and workspace root; omit to use
   *   the deployment fallback.
   * @returns the edit outcome from the inherited backend.
   */
  override async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return super.editText(await this.checkedTarget(target, sandboxPolicy), edit, expected, signal)
  }

  /**
   * Fence the mutation before delegating to the local provider.
   * @param sandboxPolicy - per-call mode and workspace root; omit for the deployment fallback.
   */
  override async patchText(
    target: FsTarget, hunks: Parameters<LocalFileSystem['patchText']>[1], expected?: { version: FsVersion },
    signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return super.patchText(await this.checkedTarget(target, sandboxPolicy), hunks, expected, signal)
  }

  /**
   * Fence the mutation before delegating to the local provider.
   * @param sandboxPolicy - per-call mode and workspace root; omit for the deployment fallback.
   */
  override async deleteFile(
    target: FsTarget, expected?: { version: FsVersion }, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsDeleteOutcome> {
    return super.deleteFile(await this.checkedTarget(target, sandboxPolicy), expected, signal)
  }

  /**
   * Fence the mutation before delegating to the local provider.
   * @param sandboxPolicy - per-call mode and workspace root; omit for the deployment fallback.
   */
  override async moveFile(
    source: FsTarget, destination: FsTarget, options: Parameters<LocalFileSystem['moveFile']>[2],
    signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome> {
    const checkedSource = await this.checkedTarget(source, sandboxPolicy)
    const checkedDestination = await this.checkedTarget(destination, sandboxPolicy)
    return super.moveFile(checkedSource, checkedDestination, options, signal)
  }

  /**
   * Enforce the per-call policy against `target` and return the EXACT target the
   * mutation must use, so the checked identity is the mutated one (no
   * check-here-write-there TOCTOU). `read-only` denies; `workspace-write`
   * re-canonicalizes NOW (`resolve` realpaths the deepest existing ancestor,
   * reflecting a concurrently swapped symlink), requires containment under a
   * writable root, and returns THAT fresh target; `danger-full-access` returns
   * the caller's target unfenced. Throws the structured `FS_SANDBOX_DENIED` on
   * refusal — the tool layer maps it to the model-facing `[sandbox: …]` marker
   * and the escalation hint.
   */
  private async checkedTarget(target: FsTarget, sandboxPolicy?: SandboxExecutionPolicy): Promise<FsTarget> {
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    const { mode } = policy
    if (mode === 'read-only') {
      throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, 'FS_SANDBOX_DENIED')
    }
    // Even full-access mutations must not return a diff with private content;
    // preserve that mode's original canonical target identity.
    if (mode === 'danger-full-access') {
      await this.assertPublicPath(target, 'write')
      return target
    }
    // workspace-write: containment on the FRESH canonical path (catches a
    // symlink ancestor swapped since the tool resolved this target), and the
    // mutation delegates with THIS fresh target — never the stale one.
    const fresh = await this.resolve(target.displayPath)
    await this.assertPublicPath(fresh, 'write')
    let contained = false
    for (const root of writableRoots(policy)) {
      if (await isPathUnder(fresh.targetKey, root)) {
        contained = true
        break
      }
    }
    if (!contained) {
      throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, 'FS_SANDBOX_DENIED')
    }
    return fresh
  }
}

export default SandboxedFileSystem

/**
 * Error vocabulary of the domain data form.
 * @module @ocean/ocean-storage-domain/error
 */

import { StorageError } from '@ocean/ocean-storage'

/**
 * Whether a failure is storage contention. The built `@ocean/ocean-storage/unit-lock` entry carries
 * its own `StorageError` class, so a lock failure it throws does not match the main entry's prototype;
 * the `name` and stable `code` discriminants classify every copy.
 * @param error - Failure from a domain operation.
 * @returns Whether the failure reports `unit-owned` or `write-conflict`.
 */
function isStorageContention(error: unknown): error is StorageError {
  if (!(error instanceof Error) || error.name !== 'StorageError') return false
  const { code } = error as { code?: unknown }
  return code === 'unit-owned' || code === 'write-conflict'
}

/**
 * Describe how to recover from a conflicting write without exposing a storage path.
 * A rollback may report both the original write and its failed compensation.
 * @param error - Failure from a domain operation.
 * @returns The storage code and recovery advice when every failure is storage contention.
 */
export function storageContentionRecovery(error: unknown): {
  readonly code: 'unit-owned' | 'write-conflict'
  readonly message: string
} | undefined {
  const causes: readonly unknown[] = error instanceof AggregateError ? error.errors : [error]
  if (!causes.length || !causes.every(isStorageContention)) return
  return causes.some(cause => cause.code === 'write-conflict')
    ? { code: 'write-conflict', message: 'Another Host changed the stored data. Restart this Host and review the saved changes before retrying.' }
    : { code: 'unit-owned', message: 'Another Host is writing this data. Wait for it to finish or close the Host that owns the data, then retry.' }
}

/** Discriminant codes carried by every {@link DomainError}. */
export type DomainErrorCode =
  | 'already-open'
  | 'facet-unsupported'
  | 'invalid-record'
  | 'missing-key'
  | 'closed'

/** Location of the record that failed schema validation at the durable boundary. */
export interface InvalidRecordDetail {
  /** Table holding the rejected record; `''` for the global singleton. */
  readonly table: string
  /** Key of the rejected record; `''` for the global singleton. */
  readonly key: string
}

/** Construction options: standard `cause` plus the `invalid-record` location. */
export interface DomainErrorOptions extends ErrorOptions {
  /** Present exactly when `code` is `invalid-record`. */
  readonly detail?: InvalidRecordDetail
}

/**
 * Error thrown by the domain layer. The `code` is the stable contract
 * consumers may switch on; `message` is diagnostic prose. Backend failures
 * (`backend-not-found`, `version-mismatch`, …) pass through as
 * `StorageError` — the domain layer does not rewrap them.
 */
export class DomainError extends Error {
  override readonly name = 'DomainError'

  /** Present exactly when `code` is `invalid-record`. */
  readonly detail?: InvalidRecordDetail

  /**
   * @param code - Stable discriminant for the failure class.
   * @param message - Human-readable diagnostic detail.
   * @param options - Standard error options plus the `invalid-record` location.
   */
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    options?: DomainErrorOptions,
  ) {
    super(message, options)
    if (options?.detail) this.detail = options.detail
  }
}

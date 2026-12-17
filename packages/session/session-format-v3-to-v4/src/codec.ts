/** V4 framing with native tool-role admission and released physical rows. */

import { SessionFormatError, isSessionFormatJsonObject } from '@ocean/ocean-session-format'
import type { SessionFormatCodec, SessionFormatCurrentEncoder, SessionFormatHeader, SessionFormatEvent } from '@ocean/ocean-session-format'
import { releasedV2SessionFormatCodec } from '@ocean/ocean-session-format-v2-to-v3'
import { assertV4SourceRowAdmission } from './message-sources.ts'
import { assertV4RetiredSyntax } from './retired-syntax.ts'
import { assertV4SystemMessageFields } from './system-message.ts'
import { assertV4DeveloperData } from './developer.ts'
import { assertV4ForkResult } from './fork-result.ts'
import { assertV4ToolResultMessage } from './tool-role.ts'
import { assertReleasedV4Header } from './validation.ts'

/** The one header value v4 adds to the released v2 physical header. */
const SIDE_CHAT_ORIGIN = 'side-chat'

/** Read the origin of one physical header row; absent when the row carries none. */
function originOf(value: unknown): unknown {
  return isSessionFormatJsonObject(value) ? value['origin'] : undefined
}

/** Refuse a row that is not a v4 physical header. */
function assertPhysicalV4(value: unknown): void {
  if (!isSessionFormatJsonObject(value) || value['version'] !== 4) throw new SessionFormatError('expected format v4 physical header')
}

/**
 * The released v2 image of one v4 header: version 2 and without the
 * side-chat origin, which the released v2 codec refuses. Every other origin
 * passes for that codec to validate.
 */
function physicalV2(value: Readonly<Record<string, unknown>>): SessionFormatHeader {
  const { ['origin']: origin, ...rest } = value
  return {
    ...rest,
    version: 2,
    ...origin === undefined || origin === SIDE_CHAT_ORIGIN ? {} : { origin },
  } as SessionFormatHeader
}

/** The side-chat origin to restore on one released v2 header image; empty for every other origin. */
function v4Origin(origin: unknown): { readonly origin?: 'side-chat' } {
  return origin === SIDE_CHAT_ORIGIN ? { origin: SIDE_CHAT_ORIGIN } : {}
}

/**
 * V4 physical encoder and decoder retain the released row framing while
 * validating the native tool-role message directly. The header travels
 * beside the released v2 codec with its side-chat origin held back and
 * restored around each call.
 */
export const releasedV4SessionFormatCodec = Object.freeze({
  version: 4,
  decodeHeader(value) {
    assertPhysicalV4(value)
    const row = value as Readonly<Record<string, unknown>>
    const origin = v4Origin(originOf(value))
    return { ...releasedV2SessionFormatCodec.decodeHeader(physicalV2(row)), version: 4, ...origin }
  },
  createDecoder(value, recovery) {
    assertPhysicalV4(value)
    const row = value as Readonly<Record<string, unknown>>
    const decoder = releasedV2SessionFormatCodec.createDecoder(physicalV2(row), recovery)
    return {
      ...decoder,
      header: { ...decoder.header, version: 4, ...v4Origin(originOf(value)) },
      decodeRow(row, context) {
        assertV4RowAdmission(row)
        decoder.decodeRow(row, {
          emitRun: context.emitRun.bind(context),
          emitEvent: context.emitEvent.bind(context),
        })
      },
    }
  },
  encodeHeader(header, inheritedEventCount) {
    assertReleasedV4Header(header)
    const encoded = releasedV2SessionFormatCodec.encodeHeader(physicalV2({ ...header, version: 2 }), inheritedEventCount)
    return { ...encoded, version: 4, ...v4Origin(originOf(header)) }
  },
  encodeEvent(event: SessionFormatEvent) {
    if (event.type === 'developer/message' && event['ignorable'] === true) {
      assertV4DeveloperData(event)
      assertV4RetiredSyntax(event)
    }
    assertV4RowAdmission(event)
    return releasedV2SessionFormatCodec.encodeEvent(event)
  },
} satisfies SessionFormatCodec & SessionFormatCurrentEncoder)

/**
 * Apply native V4 admission before a scanner discards a recoverable suffix.
 * Ignorable developer payloads require reader vocabulary; physical decoding defers them.
 * @param row - parsed physical row before framing and source-event range decoding.
 * @param knownEventTypes - installed event types, supplied by native readers before tail recovery.
 */
export function assertV4RowAdmission(row: unknown, knownEventTypes?: ReadonlySet<string>): void {
  if (isSessionFormatJsonObject(row)) {
    if (row['type'] === 'developer/message' && row['ignorable'] === true
      && knownEventTypes?.has('developer/message') !== true) return
    assertV4DeveloperData(row as unknown as SessionFormatEvent)
  }
  assertV4SourceRowAdmission(row)
  assertV4RetiredSyntax(row)
  assertV4SystemMessageFields(row)
  if (!isSessionFormatJsonObject(row) || row['type'] !== 'tool/result') return
  const event = row as unknown as SessionFormatEvent
  assertV4ToolResultMessage(event)
  assertV4ForkResult(event)
}

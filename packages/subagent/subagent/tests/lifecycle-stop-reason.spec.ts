/** Terminal stop reasons derived from a child's own turn ending. */
import { expect, it } from 'vitest'
import { Session, SessionId } from '@ocean/ocean-session'
import { epochStopReason } from '../src/lifecycle.ts'

it('reports a child turn that ended in error as an error stop reason', () => {
  const session = Session.create(SessionId('failed-child-turn'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', {
    turn: 1,
    reason: { kind: 'error', error: { message: 'provider failed', code: 'UNKNOWN' } },
  })
  expect(epochStopReason(session.snapshotEvents())).toBe('error')
})

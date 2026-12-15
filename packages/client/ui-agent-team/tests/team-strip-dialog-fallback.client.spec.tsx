// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionId } from '@ocean/ocean-session/types'
import type { TeamProjection } from '@ocean/ocean-agent-team/client'
import type { SessionListState, SessionSnapshot, SessionSummary } from '@ocean/ocean-api-session-controller/client'
import { createSnapshotStore } from '@ocean/ocean-client-store'
import { bindSnapshotSelector, makeTranslate, sessionSnapshot } from '@ocean/ocean-client-test-runtime'
import { zh as commonZh } from '@ocean/ocean-client-locale/src/locales/zh.ts'

vi.mock('../src/client/TeamDelegationStrip.module.css', () => ({
  default: new Proxy<Record<string, string | undefined>>({ dialog: undefined, content: undefined }, {
    get: (target, key) => typeof key === 'string' && key in target ? target[key] : 'class',
  }),
}))

const { TeamDelegationStrip } = await import('../src/client/TeamDelegationStrip.tsx')
import type { TeamDelegationStripProps } from '../src/client/TeamDelegationStrip.tsx'
import { zh } from '../src/client/locales.ts'

const SESSION = 'root-session-id' as SessionId
const coordinator: TeamProjection = { enabled: true, tasks: [] }
afterEach(cleanup)

describe('TeamDelegationStrip dialog styling', () => {
  it('renders the add-goal dialog without CSS module dialog classes', () => {
    const summary = { id: SESSION, displayTitle: SESSION, running: false, retainedBy: {}, blank: false, updatedAt: 0,
      projectionValues: { agentPreset: 'teamwork-coordinator' } } as SessionSummary
    const sessions = createSnapshotStore<SessionListState>({
      ids: [SESSION], byId: { [SESSION]: summary }, phase: 'ready',
      projectionsBySession: { [SESSION]: { state: 'ready', error: null, values: { agentTeam: coordinator } } },
    })
    const snapshot: SessionSnapshot = { ...sessionSnapshot(SESSION), subagent: null }
    const props = {
      sessionId: SESSION,
      useSession: (select: (value: SessionSnapshot) => unknown) => select(snapshot),
      useProjection: ((_key: 'agentTeam', selector?: (value: TeamProjection | undefined) => unknown) =>
        bindSnapshotSelector(sessions)((state) => {
          const value = state.projectionsBySession[SESSION]?.values.agentTeam
          return selector === undefined ? value : selector(value)
        })) as TeamDelegationStripProps['useProjection'],
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: (
        select: (value: ReadonlyMap<SessionId, { readonly running: boolean | undefined }>) => unknown,
      ) => select(new Map()),
      enqueue: vi.fn(async () => null),
      prioritize: vi.fn(async () => null),
      pauseTeam: vi.fn(async () => null),
      stopTeam: vi.fn(async () => null),
      openOwnerChat: vi.fn(),
      t: makeTranslate(zh, commonZh),
    } as TeamDelegationStripProps
    render(<TeamDelegationStrip {...props} />)
    const trigger = screen.getByRole('button', { name: zh['queue.add'] })
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

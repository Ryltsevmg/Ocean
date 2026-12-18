/**
 * Session-bound input registry and default-send routing for Conversation.
 * Each retained Session binding owns one shell, its input listeners, and its
 * catalog subscription. Saved drafts enter the model before the first lookup
 * returns; Session-scope disposal releases the shell and its resources.
 */
import type {} from '@ocean/ocean-client-product-analytics/client'
import type { PlanProjection } from '@ocean/ocean-plan-mode/types'
import type { GoalProjection } from '@ocean/ocean-goal/types'
import type { Context } from '@deepseek-ai/cordis'
import type {
  ISessions, SessionBinding, SessionFace,
} from '@ocean/ocean-api-session-controller/client'
import type { SessionRequestId } from '@ocean/ocean-api-session-controller/types'
import type { SessionId, SessionSeq } from '@ocean/ocean-session/types'
import type { TranslateNS } from '@ocean/ocean-client-locale/client'
import type { InboxState } from '@ocean/ocean-agent/types'
import type { ModelSelectionProjection } from '@ocean/ocean-agent/types'
import type { ObservableSnapshot } from '@ocean/ocean-client-store'
import type {
  DraftAttachmentId, DraftAttachmentSerializationResult, DraftInitializationOptions, DraftInitializationResult, InputTriggerController,
  QuoteInsert, SessionInputResolver, SessionInput, SubmitOutcome,
} from '../contract/input.ts'
import type { ComposerKeyboard } from '../contract/draft-editor.ts'
import type { ComposerBlocks } from '../contract/composer-blocks.ts'
import type { InputSubmitMode } from '../contract/composer-submission.ts'
import type { PopupDismissFace } from './facade.ts'
import { SessionInputShell } from './facade.ts'
import { reportMessageSubmission } from './submission-analytics.ts'
import { readConversationDraft } from '../stores.ts'
import { PendingPrompts, type SavedPrompt } from '../pending-prompts.ts'
import type { DraftSnapshot } from '../contract/draft-editor.ts'

/** Structural command face for per-session popup resolution. */
interface CommandFace {
  popupFor(actx: Context): PopupDismissFace
}

/** Optional input-trigger service resolved without importing its implementation. */
interface InputTriggerServiceFace {
  /** @param actx - Session scope. @returns that Session's trigger provider. */
  sessionOf(actx: Context): InputTriggerController
}

/** Attachment-send face resolved lazily to keep hub/service construction acyclic. */
interface ConversationAttachmentFace {
  readonly blocks: ComposerBlocks
  sendSession(
    session: SessionFace,
    text: string,
    attachmentIds: readonly DraftAttachmentId[],
    mode: InputSubmitMode,
    signal?: AbortSignal,
    accept?: () => void,
    pending?: { store: PendingPrompts; draft: DraftSnapshot },
  ): Promise<SubmitOutcome>
  serializeDraftAttachments(attachmentIds: readonly DraftAttachmentId[]): Promise<DraftAttachmentSerializationResult>
  createDrafts(sessionId: SessionId, files: readonly File[], uploadImages: boolean): readonly { readonly id: DraftAttachmentId }[]
  releaseDraftAttachment(id: DraftAttachmentId): void
}

/** Session-addressed input facade registry (SessionInputResolver face + composer-layer extras). */
export class InputHub implements SessionInputResolver {
  private readonly shells = new WeakMap<SessionBinding, SessionInputShell>()
  private readonly retryingClaims = new WeakSet<SessionBinding>()
  private readonly pending = new WeakMap<SessionBinding, PendingPrompts>()

  /** Read the saved submissions belonging to a retained ordinary Session.
   * @param binding - Retained Session.
   * @returns That Session's submission store.
   */
  pendingFor(binding: SessionBinding): PendingPrompts {
    let pending = this.pending.get(binding)
    if (pending === undefined) {
      pending = new PendingPrompts(binding.sessionId, () => this.t('input.promptStorageError'), () => this.shells.get(binding)?.draftSnapshot)
      this.pending.set(binding, pending)
    }
    return pending
  }

  /** Bind the standard draft writer while a Desktop recovery can assume ownership of that draft.
   * @param sessionId - Retained Session.
   * @param write - Standard conversation draft writer.
   * @returns Writer and subscription disposer.
   */
  bindDraftPersistence(sessionId: SessionId, write: (draft: DraftSnapshot) => void): () => void {
    const binding = this.sessions().binding(sessionId)
    if (binding === undefined) throw new Error(`conversation.input: session "${sessionId}" resolved no binding`)
    const store = this.pendingFor(binding)
    const reset = () => { write({ text: '', references: [] }) }
    store.resetOrdinaryDraft = reset
    const unbind = this.shellFor(binding).bindDraftPersistence((draft) => {
      if (!store.privateEditor || binding.session.getSnapshot().subagent !== null) write(draft)
    })
    return () => {
      if (store.resetOrdinaryDraft === reset) store.resetOrdinaryDraft = undefined
      unbind()
    }
  }

  /** Retry the saved payload independently of the current draft.
   * @param binding - Retained Session.
   * @param prompt - Saved ordinary submission.
   * @param signal - Optional cancellation signal.
   * @returns Host confirmation or failure.
   */
  async retrySaved(binding: SessionBinding, prompt: SavedPrompt, signal?: AbortSignal): Promise<SubmitOutcome> {
    const store = this.pendingFor(binding)
    await store.refresh()
    if (!store.entries.getSnapshot().some(p => p.requestId === prompt.requestId)) return { kind: 'success' }
    const result = await binding.session.prompt(prompt.content, prompt.mode, signal, prompt.requestId)
    if (result.ok || result.error.code === 'session/prompt-outcome-unknown') await store.remove(prompt.requestId)
    if (result.ok) return { kind: 'success' }
    if (result.error.code === 'session/prompt-outcome-unknown') return { kind: 'error' }
    return { kind: 'error', recovery: { retry: next => this.retrySaved(binding, prompt, next), abandon() {} } }
  }

  /**
   * @param ctx - client root context (services resolved lazily per call — boot order stays free).
   * @param t - conversation-namespace translate thunk (reads the active locale at call time).
   */
  constructor(
    private readonly rootCtx: Context,
    private readonly t: TranslateNS<'conversation'>,
  ) {}

  /**
   * Resolve the facade for one session-scope ctx (SessionInputResolver face).
   * @param actx - session-scope context.
   * @returns the resident per-session facade.
   */
  for(actx: Context): SessionInput {
    const sessions = this.sessions()
    const session = sessions.sessionOf(actx)
    const binding = session === undefined ? undefined : sessions.binding(session.sessionId)
    if (binding === undefined || binding.session !== session) {
      throw new Error('conversation.input.for requires a retained Session scope')
    }
    return this.shellFor(binding)
  }

  requestDraftInitialization(binding: SessionBinding, options: DraftInitializationOptions): DraftInitializationResult {
    if (this.sessions().binding(binding.sessionId) !== binding) {
      throw new Error('conversation.input.requestDraftInitialization requires a retained Session binding')
    }
    return this.shellFor(binding).requestDraftInitialization(options)
  }

  /**
   * Insert one quote as the next number of a labelled heading sequence in a
   * Session's composer (SessionInputResolver face).
   * @param sessionId - Session whose composer receives the quote.
   * @param label - heading text between `## ` and its number, compared literally.
   * @param quote - builds the quote from the next one-based number.
   * @returns whether the composer accepted the quote; false without a retained Session.
   */
  insertNumberedQuote(sessionId: SessionId, label: string, quote: (index: number) => QuoteInsert): boolean {
    const binding = this.sessions().binding(sessionId)
    return binding !== undefined && this.shellFor(binding).insertNumberedQuote(label, quote)
  }

  /**
   * Resolve the resident shell for an already-retained, addressable Session binding.
   * Draft import completes before return. The Session scope owns input listeners,
   * the inject-managed catalog subscription, and shell teardown.
   * @param binding - session assembly handle.
   * @returns the shell.
   */
  shellFor(binding: SessionBinding): SessionInputShell {
    const existing = this.shells.get(binding)
    if (existing !== undefined) return existing
    const { session, ctx: actx } = binding
    const shell: SessionInputShell = new SessionInputShell({
      actx,
      submissionState: () => {
        const state = session.getSnapshot()
        const model = session.projections.faceOf('modelSelection').getSnapshot() as ModelSelectionProjection | undefined
        const plan = session.projections.faceOf('plan').getSnapshot() as PlanProjection | undefined
        const goal = session.projections.faceOf('goal').getSnapshot() as GoalProjection | null | undefined
        const agentPreset = session.projections.faceOf('agentPreset').getSnapshot()
        const selection = model?.next ?? model?.lastUsed
        return Object.freeze({
          ...state.blank ? {} : { sessionId: state.sessionId },
          ...selection == null ? {} : { model: Object.freeze({
            provider: selection.provider, name: selection.model,
            ...selection.reasoningEffort === undefined ? {} : { effort: selection.reasoningEffort },
          }) },
          runMode: plan?.active ? 'plan' : goal?.goal.phase === 'active' ? 'goal' : 'default',
          running: state.running,
          newSession: state.blank,
          ...typeof agentPreset === 'string' ? { agentPreset } : {},
        })
      },
      messageSubmitted: (submission) => { reportMessageSubmission(this.rootCtx, submission) },
      inputTriggers: () => this.controller(actx),
      popup: () => this.popup(actx),
      inbox: session.projections.faceOf('inbox') as ObservableSnapshot<InboxState | undefined>,
      defaultSink: async (text, attachmentIds, mode, signal, accept) => {
        if (session.getSnapshot().subagent !== null || (text === '' && !attachmentIds.length)) {
          return this.sink(session, text, attachmentIds, mode, signal, accept)
        }
        const draft = shell.submittingDraft
        await restored
        if (signal.aborted) throw signal.reason
        if (ambiguous && shell.snapshot.draftRev === initialRevision && store.entries.getSnapshot().some(p => p.draft === originalDraft)) {
          shell.notify('info', this.t('input.selectSavedPrompt'))
          return { kind: 'error' }
        }
        if (restoredPrompt !== undefined && shell.snapshot.draftRev === initialRevision && !attachmentIds.length
          && store.entries.getSnapshot().some(p => p.requestId === restoredPrompt?.requestId)) {
          return this.retrySaved(binding, restoredPrompt, signal)
        }
        return this.conversation().sendSession(session, text, attachmentIds, mode, signal, accept, { store, draft })
      },
      createImageDraft: (file) => {
        const [draft] = this.conversation().createDrafts(session.sessionId, [file], false)
        if (!draft) throw new Error('conversation.input: missing draft for the selected image')
        return draft.id
      },
      quoteRemoveLabel: () => this.t('quote.remove'),
      quoteInsertionAllowed: () => {
        const state = session.getSnapshot()
        return !state.removed && (state.subagent === null
          || state.subagent.address.mode === 'continuable')
          && this.conversation().blocks.storeFor(session.sessionId).getSnapshot() === undefined
      },
      steerQueue: () => { void this.steerQueue(session, shell) },
      commandAttachments: {
        serialize: async (ids) => {
          const result = await this.conversation().serializeDraftAttachments(ids)
          return result.attachments
        },
        // Asymmetric with serialize on purpose: release settles AFTER the
        // submit RPC, where session teardown may already have unloaded the
        // conversation service (the same tolerance as the scope disposer
        // above); leaked preview URLs then die with the document.
        release: (ids) => {
          const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
          for (const attachmentId of ids) conversation?.releaseDraftAttachment(attachmentId)
        },
        unsupportedNotice: token => this.t('command.attachmentsUnsupported', {
          command: token.trim().replace(/^\//u, ''),
        }),
      },
    })
    this.shells.set(binding, shell)
    // The one teardown axis: listeners, shell, and map entries all ride the
    // scope fiber (nothing here outlives the scope).
    actx.effect(() => {
      const offs = [
        actx.on('slash/input-begin-command', req =>
          shell.beginCommand(req.claim, req.span) ? true : undefined),
        actx.on('slash/input-insert-reference', req =>
          shell.insertReference(req.reference, req.span) ? true : undefined),
        actx.on('slash/input-consume-token', req =>
          shell.consumeToken(req.guard) ? true : undefined),
        actx.on('slash/input-insert-text', req =>
          shell.insertText(req.text, req.span, req.continue === true) ? true : undefined),
      ]
      return () => {
        for (const off of offs) off()
        const drafts = shell.dispose()
        this.shells.delete(binding)
        const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
        for (const attachmentId of drafts) conversation?.releaseDraftAttachment(attachmentId)
      }
    }, 'conversation.input: session shell')
    actx.inject(['inputTriggers'], (scope) => {
      scope.effect(() => {
        shell.refreshLexiconSubscription()
        return () => { shell.refreshLexiconSubscription() }
      }, 'conversation.input: reference catalogs')
    })
    const store = this.pendingFor(binding)
    const privateEditor = store.privateEditor && session.getSnapshot().subagent === null
    if (!privateEditor) shell.setDraft(readConversationDraft(binding.sessionId))
    let initialRevision = shell.snapshot.draftRev
    let originalDraft = JSON.stringify(shell.draftSnapshot)
    let restoringEditor = false
    let ambiguous = false
    let restoredPrompt: SavedPrompt | undefined
    const restored = store.ready.then(async () => {
      if (session.getSnapshot().subagent !== null) return
      const draft = await store.readEditorDraft() ?? (privateEditor ? readConversationDraft(binding.sessionId) : undefined)
      if (shell.snapshot.draftRev !== initialRevision) {
        await store.writeEditorDraft(shell.draftSnapshot, shell.snapshot.phase === 'sending')
        return
      }
      if (draft !== undefined) {
        restoringEditor = true
        try { shell.setDraft(draft) } finally { restoringEditor = false }
        initialRevision = shell.snapshot.draftRev
        originalDraft = JSON.stringify(shell.draftSnapshot)
      }
      const matches = store.entries.getSnapshot().filter(p => p.draft === originalDraft)
      ambiguous = matches.length > 1
      if (matches.length === 1) restoredPrompt = matches[0]
      const prompt = restoredPrompt
      if (prompt !== undefined) {
        store.editorRequest = prompt.requestId
        shell.recoverSubmission({ retry: signal => this.retrySaved(binding, prompt, signal), abandon() {} })
      }
    })
    actx.effect(() => {
      let revision = shell.snapshot.draftRev
      const off = shell.state.subscribe(() => {
        if (revision === shell.snapshot.draftRev) return
        revision = shell.snapshot.draftRev
        if (!privateEditor || restoringEditor) return
        void store.writeEditorDraft(shell.draftSnapshot, shell.snapshot.phase === 'sending').catch((error: unknown) => {
          shell.notify('error', error instanceof Error ? error.message : String(error))
        })
      })
      const refresh = (event: StorageEvent) => {
        if (event.key !== null && !event.key.startsWith('ocean.pending-prompt.')) return
        void store.refresh().catch((error: unknown) => { shell.notify('error', error instanceof Error ? error.message : String(error)) })
      }
      window.addEventListener('storage', refresh)
      return () => {
        off()
        window.removeEventListener('storage', refresh)
      }
    }, 'conversation.input: cross-document prompt recovery')
    void restored.catch((error: unknown) => { shell.notify('error', error instanceof Error ? error.message : String(error)) })
    return shell
  }

  /**
   * Resident shell by session id (service-face path; the provide channel has
   * normally created it already — this covers direct id-addressed access).
   * @param id - session id.
   * @returns the shell.
   */
  shell(id: SessionId): SessionInputShell {
    const binding = this.sessions().binding(id)
    if (binding === undefined) throw new Error(`conversation.input: session "${id}" resolved no binding`)
    return this.shellFor(binding)
  }

  /**
   * The InputBar-exclusive keyboard command face: the shell
   * satisfies it structurally; package-internal — handed through the
   * composer-bar entry's inject, never across a plugin boundary.
   * @param id - session id.
   * @returns the shell as the keyboard face.
   */
  keyboard(id: SessionId): ComposerKeyboard {
    return this.shell(id)
  }

  /**
   * Submit empty input to retry a failed generation through the ordinary composer. Stale
   * failures, active work, and drafts keep their current input unchanged.
   * @param id - retained ordinary Session identity.
   * @param failureSeq - failed turn/end sequence the displayed button addresses.
   */
  retry(id: SessionId, failureSeq: SessionSeq): void {
    const binding = this.sessions().binding(id)
    if (binding === undefined
      || binding.session.projections.faceOf('conversationContinuation').getSnapshot() !== failureSeq) return
    const session = binding.session.getSnapshot()
    const shell = this.shellFor(binding)
    const input = shell.snapshot
    const inbox = binding.session.projections.faceOf('inbox').getSnapshot() as InboxState | undefined
    if (session.running || session.removed || session.openState !== 'open' || session.subagent !== null
      || session.pendingSubmissions.length > 0 || input.phase !== 'plain'
      || input.draft.trim() !== '' || input.attachmentIds.length > 0
      || (inbox?.['next-turn'].length ?? 0) > 0
      || inbox?.['next-step'].some(message => message.source.kind === 'user')
      || this.conversation().blocks.storeFor(id).getSnapshot() !== undefined) return
    shell.submit('queue', 'click', true)
  }

  /**
   * Request another admission for the oldest failed claim. The Host owns its original content.
   * @param id - retained ordinary Session identity.
   * @param requestId - identity of the failed prompt shown by the composer.
   * @returns completion of the admission attempt.
   */
  async retryClaim(id: SessionId, requestId: SessionRequestId): Promise<void> {
    const binding = this.sessions().binding(id)
    if (binding === undefined || this.retryingClaims.has(binding)) return
    const claims = binding.session.projections.faceOf('failedPromptClaims').getSnapshot() as readonly SessionRequestId[] | undefined
    if (claims?.[0] !== requestId) return
    const session = binding.session.getSnapshot()
    const shell = this.shellFor(binding)
    if (session.running || session.removed || session.openState !== 'open' || session.subagent !== null
      || session.pendingSubmissions.length > 0 || shell.snapshot.phase !== 'plain'
      || this.conversation().blocks.storeFor(id).getSnapshot() !== undefined) return
    this.retryingClaims.add(binding)
    try {
      await binding.session.prompt([], 'queue', undefined, requestId)
    } catch (error) {
      shell.notify('error', error instanceof Error ? error.message : String(error))
    } finally {
      this.retryingClaims.delete(binding)
    }
  }

  /**
   * Query file intake without creating a Session input.
   * @param id - target Session.
   * @returns whether its mounted composer currently accepts files.
   */
  canPickFiles(id: SessionId): boolean {
    const binding = this.sessions().binding(id)
    return binding !== undefined && this.shells.get(binding)?.canPickFiles() === true
  }

  /**
   * Open the target composer's file dialog under its live intake policy.
   * @param id - target Session.
   */
  pickFiles(id: SessionId): void {
    const binding = this.sessions().binding(id)
    if (binding !== undefined) this.shells.get(binding)?.pickFiles()
  }

  /**
   * Resolve the optional slash controller for composer chrome that launches
   * the shared candidate menu without typing a trigger.
   * @param id - session id.
   * @returns the resident controller, or undefined when no trigger provider is installed.
   */
  inputTriggers(id: SessionId): InputTriggerController | undefined {
    const binding = this.sessions().binding(id)
    return binding === undefined ? undefined : this.controller(binding.ctx)
  }

  /**
   * Default sink: prompt while the composer holds the sent draft. The session
   * is always a real host entity (materialized when its workspace was picked),
   * so there is exactly one path; a refused or failed prompt is an ordinary
   * prompt failure (banner via promptError, draft kept in the composer).
   */
  private sink(
    session: SessionFace,
    text: string,
    attachmentIds: readonly DraftAttachmentId[],
    mode: InputSubmitMode,
    signal: AbortSignal,
    accept: () => void,
  ): Promise<SubmitOutcome> {
    if (text === '' && attachmentIds.length === 0) {
      return session.prompt([], mode, signal).then(result => result.ok ? { kind: 'success' } : { kind: 'error' })
    }
    return this.conversation().sendSession(session, text, attachmentIds, mode, signal, accept)
  }

  /**
   * Submit every still-pending queued message through QueueDock Steer, in FIFO
   * request order — the same operation as the queue dock's per-row button.
   * An Agent stopping before a command (`session/steer-unavailable`) or a row already
   * claimed by the agent (`session/queue-item-not-found`) converges silently, while a
   * genuine failure surfaces as one composer notice. Repeated triggers
   * (e.g. two rapid empty-draft chords) rely on that `session/queue-item-not-found`
   * convergence: the snapshot may still list a row the host already steered,
   * and the duplicate Steer is a silent no-op.
   * @param session - the addressed host session.
   * @param shell - the resident shell (notice outlet).
   */
  /**
   * Check whether a queue shortcut has a target before consuming the keystroke.
   * @param sessionId - main Session addressed by the shortcut.
   * @returns whether the current inbox contains a next-turn message.
   */
  hasQueuedMessage(sessionId: SessionId): boolean {
    const binding = this.sessions().binding(sessionId)
    const inbox = binding?.session.projections.faceOf('inbox').getSnapshot() as InboxState | undefined
    return (inbox?.['next-turn'].length ?? 0) > 0
  }

  /**
   * Steer the oldest queued message, matching the queue dock's first-row action.
   * @param sessionId - session whose queue is addressed.
   */
  async steerOldest(sessionId: SessionId): Promise<void> {
    const binding = this.sessions().binding(sessionId)
    if (binding === undefined) return
    const inbox = binding.session.projections.faceOf('inbox').getSnapshot() as InboxState | undefined
    const item = inbox?.['next-turn'][0]
    if (item === undefined) return
    const shell = this.shellFor(binding)
    try {
      const result = await binding.session.updateQueue(item.id, { kind: 'steer' })
      if (result.ok) return
      if (result.error.code === 'session/steer-unavailable' || result.error.code === 'session/queue-item-not-found') return
    } catch {
      // A rejected transport is reported like any other failed queue action.
    }
    shell.notify('error', this.t('queue.steerFailed'))
  }

  private async steerQueue(session: SessionFace, shell: SessionInputShell): Promise<void> {
    const inbox = session.projections.faceOf('inbox').getSnapshot() as InboxState | undefined
    const queued = inbox?.['next-turn'] ?? []
    if (queued.length === 0) return
    for (const item of queued) {
      const result = await session.updateQueue(item.id, { kind: 'steer' })
      if (result.ok) continue
      if (result.error.code === 'session/steer-unavailable' || result.error.code === 'session/queue-item-not-found') return
      shell.notify('error', this.t('queue.steerFailed'))
      return
    }
  }

  private controller(actx: Context): InputTriggerController | undefined {
    if (this.sessions().sessionOf(actx) === undefined) return undefined
    const inputTriggers = this.rootCtx.get('inputTriggers') as InputTriggerServiceFace | undefined
    return inputTriggers?.sessionOf(actx)
  }

  private popup(actx: Context): PopupDismissFace | undefined {
    if (this.sessions().sessionOf(actx) === undefined) return undefined
    const command = this.rootCtx.get('commandUi') as CommandFace | undefined
    return command?.popupFor(actx)
  }

  private sessions(): ISessions {
    const sessions = this.rootCtx.get('sessions')
    if (sessions === undefined) throw new Error('conversation.input: sessions service unavailable')
    return sessions
  }

  private conversation(): ConversationAttachmentFace {
    const conversation = this.rootCtx.get('conversation') as ConversationAttachmentFace | undefined
    if (conversation === undefined) throw new Error('conversation.input: conversation service unavailable')
    return conversation
  }
}

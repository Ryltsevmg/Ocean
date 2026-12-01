/** Agent-facing current-profile management using the same service as Web controls. */
import { assertNever } from '@ocean/ocean-util-values'
import type { Context } from '@deepseek-ai/cordis'
import type {} from './index.ts'
import type {} from '@ocean/ocean-sandbox-policy'
import type {} from '@ocean/ocean-user-approval'
import { approveEscalation, SandboxEscalationError } from '@ocean/ocean-sandbox'
import type { ChangeResult, ManagementError, PluginEntryId, PluginInstallFailureKind, RestartReason } from './types.ts'
import { defineTool, type ToolRunContext } from '@ocean/ocean-tools'
import { getOceanRuntimeVersion } from '@ocean/ocean-app-boot'

/** What the model does next for each refusal the manager reports. */
const ERROR_STEPS: Record<ManagementError['code'], string> = {
  'management-required': 'This entry belongs to plugin management itself and cannot be changed.',
  'unaddressable': 'This entry has no unique profile patch target; tell the user to edit the profile patch file directly.',
  'unknown-plugin': 'Call list_plugins and retry with an exact entryId.',
  'invalid-spec': 'Retry with an npm package name, a git URL, a tarball URL, or an absolute local directory.',
  'already-installed': 'The package is already installed; to install another version, call remove_bundle first, then install_bundle again.',
  'ambiguous-install': 'The dependency change named no single package; call list_bundles to see what was installed.',
  'not-bundle': 'The package declares no ocean.bundle and cannot be managed as a plugin; install a OCEAN plugin bundle instead.',
  'not-removable': 'Call list_bundles; only bundles marked removable can be removed.',
  'stop-profile': 'This profile runs without HMR; tell the user to stop OCEAN and run `ocean plugin --profile <profile> remove <bundle>`.',
  'bundle-in-use': 'Call list_plugins, disable the entries from other layers that still use this bundle, then retry.',
  'stale-approval': 'Call install_bundle again without approvedBuilds to read the current pendingBuilds.',
  'incompatible-version': 'Install a version compatible with the running OCEAN. A version exemption needs the user\'s explicit acceptance of crash and data-loss risk.',
  'unsupported-platform': 'This bundle cannot run on the current Host platform; ask the user to use a supported Host.',
  'unexpected-package': 'The source installed another package or version than requested and was rolled back; report this to the user.',
  'published-offer-unavailable': 'Refresh the catalogue before retrying the installation.',
  'published-archive-mismatch': 'Do not install the package; report the archive mismatch to the maintainer.',
  'operation-error': 'Report the diagnostic to the user; retry only after its cause is addressed.',
}

/** What the model does next for each package-manager failure. */
const FAILURE_STEPS: Partial<Record<PluginInstallFailureKind, string>> = {
  'pnpm-missing': 'pnpm is not available to OCEAN; tell the user to install pnpm.',
  'timeout': 'Retry, or retry with another registry.',
  'not-found': 'Check the package name and version with the user, then retry.',
  'no-matching-version': 'Retry with a published version.',
  'network': 'Retry later or pass another registry.',
  'disk-full': 'Tell the user to free disk space, then retry.',
  'permission': 'Tell the user OCEAN cannot write the profile directory; retry after they fix its permissions.',
  'build-blocked': 'Ask the user whether to allow the install scripts of the packages in pendingBuilds; if they approve, retry with approvedBuilds.',
}

/** Why a change waits for a restart, as the model tells the user. */
const RESTART_STEPS: Record<RestartReason, string> = {
  'no-hmr': 'this profile applies changes only at startup',
  'package-moved': 'an installed package now resolves to another directory, or the change replaces a package the OCEAN installation provides; remove a package before installing it from another location',
  'host-module': 'the change reaches modules OCEAN itself loaded',
  'unmanaged-plugin': 'the change reaches a plugin running outside the plugin list',
  'module-comparison': 'OCEAN could not compare loaded plugins with their files',
}

/**
 * The model-facing result of a change: the manager's result plus the next step its outcome calls for.
 * @param result The manager's result.
 * @returns The result with `nextStep` when it is not plainly applied.
 */
function withNextStep(result: ChangeResult): ChangeResult & { nextStep?: string } {
  switch (result.application) {
    case 'applied':
      return result
    case 'cancelled':
      return { ...result, nextStep: 'The installation was cancelled and its files restored; nothing changed.' }
    case 'overridden':
      return { ...result, nextStep: 'Saved, but a higher-priority layer such as the agent preset overrides it; tell the user it is not in effect.' }
    case 'restart-required': {
      const reason = result.restartReason === undefined ? '' : `: ${RESTART_STEPS[result.restartReason]}`
      return { ...result, nextStep: `Tell the user to restart OCEAN to apply this change${reason}.` }
    }
    case 'failed': {
      const code = result.error?.code ?? 'operation-error'
      // A refusal code is more specific than the package manager's failure kind.
      const kind = code === 'operation-error' ? result.packageResult?.kind : undefined
      return { ...result, nextStep: (kind === undefined ? undefined : FAILURE_STEPS[kind]) ?? ERROR_STEPS[code] }
    }
    /* v8 ignore next -- ChangeResult.application is a closed union */
    default: return assertNever(result.application)
  }
}

/**
 * Request authorization for a persistent profile change even when no sandbox
 * widening is necessary. A sandbox mode is not consent to install Host code.
 * @param ctx Agent-scoped context supplying the approval channel.
 * @param exec Identity and lifetime of the exact call being authorized.
 * @param reason Operation and scope shown to the approver and stored in the audit.
 */
async function approveProfileMutation(ctx: Context, exec: ToolRunContext, reason: string): Promise<void> {
  const approver = ctx.get('approval')
  const { agent, callId, signal } = exec
  if (approver === undefined || agent === undefined) {
    throw new SandboxEscalationError('this plugin profile change requires approval, but no approval channel is available',
      'SANDBOX_ESCALATION_UNAVAILABLE')
  }
  signal.throwIfAborted()
  const decision = await approver.request({ agent, callId, signal, toolName: 'plugin_manager', reason })
  switch (decision.outcome) {
    case 'allowed-once': return
    case 'rejected':
      throw new SandboxEscalationError(decision.deniedBy === 'policy'
        ? 'this plugin profile change was denied: approval prompts are disabled in this session, so no one was asked'
        : 'the user declined this plugin profile change',
      'SANDBOX_ESCALATION_REJECTED')
    case 'cancelled':
      signal.throwIfAborted()
      throw new SandboxEscalationError('approval for this plugin profile change was cancelled', 'SANDBOX_ESCALATION_CANCELLED')
    case 'unavailable':
      throw new SandboxEscalationError('this plugin profile change requires approval, but no approval channel is available',
        'SANDBOX_ESCALATION_UNAVAILABLE')
    /* v8 ignore next -- ApprovalDecision is a closed union validated by the approval service */
    default: return assertNever(decision, 'ApprovalDecision')
  }
}

/** Required services for the management tool. */
export const inject = ['tools', 'pluginManager', 'sandboxPolicy']

/** Register one management tool for discovery and the four persistent actions.
 * @param ctx Agent-scoped tool registration context.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'plugin_manager',
    description: 'List plugins or bundles in the current profile, enable or disable them, install a bundle, or remove an installed bundle. Listing requires danger-full-access or approval. Every change requires approval for this exact call, even in danger-full-access. Approval does not change the session permission mode. Changes affect every session in this profile. List first to obtain exact identifiers. Package installation can execute allowed build scripts. Live profiles apply changes immediately, including upgrades of installed packages; a change result that is not applied carries nextStep, which says what to do or tell the user. Unmet OCEAN version requirements (engines.ocean, else OCEAN peer dependencies) block installation and activation. Version exemptions risk crashes and data loss: warn the user and obtain explicit permission for the exact plugin and runtime versions before granting one.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list_plugins', 'list_bundles', 'set_plugin', 'set_bundle', 'install_bundle', 'remove_bundle', 'list_version_exemptions', 'set_version_exemption'], description: 'Management operation.' },
      target: { type: 'string', description: 'Plugin entry id, bundle package name, or installation spec, according to action. For an Official catalog entry, pass list_bundles installTarget.spec to install_bundle.' },
      enabled: { type: 'boolean', description: 'Required for set operations; defaults to true for installation. For set_version_exemption, true grants and false revokes.' },
      runtimeVersion: { type: 'string', description: 'For set_version_exemption: exact OCEAN version from list_version_exemptions. Target must be the manifest package-name@version, not an alias or version range.' },
      acceptRisk: { type: 'boolean', description: 'For granting an exemption: acknowledge possible crashes and data loss. The separate approval for this exact plugin/runtime pair is required even when true.' },
      approvedBuilds: { type: 'array', items: { type: 'string' }, description: 'For install_bundle: pass names from pendingBuilds only after the user explicitly approves running their install scripts in the conversation. This grants persistent permission for this profile.' },
      registry: { type: 'string', description: 'For install_bundle: the npm registry URL asked first, when the user names one; otherwise the configured registry is asked, and its configured fallbacks while a registry is unreachable.' },
      offset: { type: 'number', description: 'Zero-based list offset; defaults to 0.' },
      limit: { type: 'number', description: 'List page size, from 1 to 100; defaults to 25.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const policy = ctx.sandboxPolicy.resolve(exec.agent === undefined ? {} : { session: exec.agent.session })
      const risk = args.action === 'set_version_exemption' && args.enabled === true
        ? ' This exemption enables an incompatible plugin and may cause crashes and data loss.'
        : ''
      const justification = `plugin_manager ${JSON.stringify(args)}. Profile changes persist across sessions; installed Host code runs outside the workspace sandbox.${risk}`
      if (policy.mode !== 'danger-full-access') {
        await approveEscalation({
          requestedMode: 'danger-full-access', effectiveMode: policy.mode, subject: 'plugin management operation', justification,
        }, { approver: ctx.get('approval'), agent: exec.agent, callId: exec.callId,
          toolName: 'plugin_manager', signal: exec.signal })
      } else if (!args.action.startsWith('list_')) {
        await approveProfileMutation(ctx, exec, justification)
      }
      exec.signal.throwIfAborted()
      const manager = ctx.pluginManager
      switch (args.action) {
        case 'list_version_exemptions':
          return JSON.stringify({ runtimeVersion: getOceanRuntimeVersion(), ...manager.listVersionExemptions() })
        case 'set_version_exemption':
          if (args.target === undefined || args.runtimeVersion === undefined || args.enabled === undefined) {
            throw new Error('target package-name@version, runtimeVersion, and enabled are required')
          }
          return JSON.stringify(withNextStep(
            await manager.setVersionExemption(args.target, args.runtimeVersion, args.enabled, args.acceptRisk)))
        case 'list_plugins':
        case 'list_bundles': {
          const offset = args.offset ?? 0
          const limit = args.limit ?? 25
          if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw new Error('offset must be a non-negative integer and limit must be an integer from 1 to 100')
          }
          const rows = args.action === 'list_plugins' ? await manager.listPlugins() : await manager.listBundles()
          const entries = rows.slice(offset, offset + limit).map(({ meta: _meta, ...row }) =>
            'rows' in row
              // GUI listing and update eligibility do not change the tool's management operations.
              ? (({ update: _update, listedByDefault: _listedByDefault, ...bundle }) => ({
                ...bundle, rows: bundle.rows.map(({ meta: _rowMeta, ...declared }) => declared),
              }))(row)
              : row)
          return JSON.stringify({ entries, total: rows.length,
            nextOffset: offset + entries.length < rows.length ? offset + entries.length : null })
        }
        case 'set_plugin':
        case 'set_bundle': {
          if (args.target === undefined || args.enabled === undefined) throw new Error('target and enabled are required')
          return JSON.stringify(withNextStep(await (args.action === 'set_plugin'
            ? manager.setPluginEnabled(args.target as PluginEntryId, args.enabled)
            : manager.setBundleEnabled(args.target, args.enabled))))
        }
        case 'install_bundle':
          if (args.target === undefined) throw new Error('target package spec is required')
          return JSON.stringify(withNextStep(await manager.installBundle(args.target, {
            ...args.enabled === undefined ? {} : { enabled: args.enabled },
            ...args.approvedBuilds === undefined ? {} : { approvedBuilds: args.approvedBuilds },
            ...args.registry === undefined ? {} : { registry: args.registry },
          })))
        case 'remove_bundle':
          if (args.target === undefined) throw new Error('target bundle name is required')
          return JSON.stringify(withNextStep(await manager.removeBundle(args.target)))
        /* v8 ignore next -- tool JSON validation rejects actions outside the declared enum */
        default: return assertNever(args.action)
      }
    },
    presentCall: args => ({ card: 'generic', title: 'Manage profile plugins', kind: args.action.startsWith('list_') ? 'read' : 'other', rawInput: args }),
  }))
}

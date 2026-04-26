/**
 * Runtime contract shared by the daemon and CLI.
 *
 * Runtimes expose a small common surface:
 * - `resolveBinding(payload)` validates a runtime locator such as sessionId,
 *   workdir, or agentId and returns the metadata persisted in the binding store
 * - `deliverTurn(inbound, ctx)` handles a routed inbound turn
 * - optional lifecycle hooks let the daemon replay bindings and recover
 *   after restart without adapter-specific branching in startAgentFreeway()
 */

/**
 * @typedef {'claude_code'|'codex'|'openclaw'} RuntimeServiceType
 */

/**
 * @typedef {Object} RuntimeBindingPayload
 * @property {string} [adapter]
 * @property {RuntimeServiceType} serviceType
 * @property {string} [sessionId]
 * @property {string} [workdir]
 * @property {string} [projectDir]
 * @property {string} [cwd]
 * @property {string} [agentId]
 * @property {string} [code]
 * @property {string} [name]
 */

/**
 * @typedef {Object} ResolvedRuntimeBinding
 * @property {string} runtime
 * @property {string} displayName
 * @property {Record<string, any>} runtimeMeta
 */

/**
 * @typedef {Object} RuntimeDeliveryContext
 * @property {any} adapter
 * @property {Record<string, AgentRuntime>} runtimes
 * @property {(bindingId: string) => any} getBinding
 * @property {(filters?: Record<string, any>) => any[]} listBindings
 * @property {(binding: any) => Promise<any>} [cacheBinding]
 * @property {(binding: any) => Promise<any>} upsertBinding
 * @property {(inbound: any, runtimeName: string) => Promise<string>} buildImageMessageFromInbound
 * @property {any} logger
 */

/**
 * @typedef {Object} AgentRuntime
 * @property {string} name
 * @property {(payload: RuntimeBindingPayload) => Promise<ResolvedRuntimeBinding>} resolveBinding
 * @property {(inbound: any, ctx: RuntimeDeliveryContext) => Promise<boolean>} deliverTurn
 * @property {(binding: any, ctx: { adapter: any, logger: any }) => (Promise<void>|void)} [onBindingUpdated]
 * @property {(ctx: { adapter: any, getBinding: (bindingId: string) => any }) => (Promise<number>|number)} [recoverInFlight]
 * @property {(binding: any, ctx: { adapter: any, logger: any }) => (Promise<number>|number)} [reconcileAfterRestart]
 */

/**
 * Normalize user-facing runtime selectors into the canonical serviceType
 * stored in bindings and passed over the local control API.
 *
 * Supported inputs:
 * - `claude`, `claude-code`, `claude_code` -> `claude_code`
 * - `codex` -> `codex`
 * - `openclaw`, `open-claw`, `open_claw` -> `openclaw`
 */
export function normalizeServiceType(value) {
  const normalized = String(value || '').trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (!normalized || normalized === 'claude' || normalized === 'claude_code') {
    return 'claude_code';
  }
  if (normalized === 'codex') {
    return 'codex';
  }
  if (normalized === 'openclaw' || normalized === 'open_claw') {
    return 'openclaw';
  }
  return null;
}

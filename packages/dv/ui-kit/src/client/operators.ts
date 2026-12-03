/**
 * The conversation operator a DreamVerse user chooses to "run with": the DreamVerse agent loop on the chosen LLM, or an
 * outside harness the host registered as an operator, such as Claude Code. The host lists the operators it has
 * (`session.operators`); the choice for new conversations is the `operator` field of the `dv-models` settings namespace.
 *
 * @module @dv/ui-kit/operators
 */

/** The `operator` setting value that runs a conversation on the DreamVerse agent loop and the chosen LLM. */
export const DREAMVERSE_OPERATOR = 'dreamverse'

/** The prefix of the `agentPreset` value that names an operator (`operator:<id>`), as the host stores it. */
const OPERATOR_PRESET_PREFIX = 'operator:'

/** The product name the DreamVerse choice shows. */
export const DREAMVERSE_NAME = 'DreamVerse'

/** The settings namespace that holds the default operator. */
export const OPERATOR_SETTINGS_NAMESPACE = 'dv-models'

/** How long reading the default waits for a settings namespace that is still loading, in ms. */
const SETTINGS_WAIT_MS = 2000

/** One operator the host offers. */
export interface OperatorInfo {
  /** The id `session.create` takes as `operator`. */
  readonly id: string
  /** The name the UI shows. */
  readonly displayName: string
}

/** The face of `remote.session` that lists operators. */
export interface OperatorRemote {
  session: {
    operators(this: void): Promise<{ ok: true; value: readonly OperatorInfo[] } | { ok: false }>
  }
}

/** The face of the shared `dv-models` settings form that the default operator is read from. */
export interface OperatorSettingsForm {
  getSnapshot(this: void): { status: string; value?: { operator?: string } | undefined }
  subscribe(this: void, listener: () => void): () => void
}

/**
 * The operator a conversation runs on, read from its `agentPreset` projection value.
 * @param agentPreset - the conversation's `agentPreset` projection, when the list carries it.
 * @returns the operator id, or undefined for a conversation on the DreamVerse loop.
 */
export function operatorOfPreset(agentPreset: string | null | undefined): string | undefined {
  return typeof agentPreset === 'string' && agentPreset.startsWith(OPERATOR_PRESET_PREFIX)
    && agentPreset.length > OPERATOR_PRESET_PREFIX.length ? agentPreset.slice(OPERATOR_PRESET_PREFIX.length) : undefined
}

/**
 * Read the operators the host offers.
 * @param remote - the client's remote namespaces.
 * @returns the operators; empty when the host cannot list them, so the choice stays DreamVerse.
 */
export async function loadOperators(remote: OperatorRemote): Promise<readonly OperatorInfo[]> {
  try {
    const response = await remote.session.operators()
    return response.ok ? response.value : []
  } catch (_unavailable: unknown) {
    // A host without the operators method offers the DreamVerse loop alone.
    return []
  }
}

/**
 * The operator a new conversation runs on.
 * @param saved - the `operator` setting.
 * @param offered - the operators the host offers now.
 * @returns the operator id, or undefined for the DreamVerse loop: a missing or `dreamverse` setting, and a saved
 *   operator the host no longer offers, so a removed harness never blocks conversation creation.
 */
export function operatorForNewConversation(saved: string | undefined, offered: readonly OperatorInfo[]): string | undefined {
  return saved !== undefined && saved !== DREAMVERSE_OPERATOR && offered.some(operator => operator.id === saved) ? saved : undefined
}

/**
 * Read the saved `operator` setting once its first load has settled, so an unloaded document is not read as DreamVerse.
 * @param form - the shared `dv-models` form.
 * @returns the setting; undefined when absent, unavailable, or still loading after the wait.
 */
export async function savedOperator(form: OperatorSettingsForm): Promise<string | undefined> {
  const first = form.getSnapshot()
  if (first.status !== 'loading') return first.value?.operator
  return await new Promise((resolve) => {
    const finish = (value: string | undefined): void => {
      clearTimeout(timer)
      stop()
      resolve(value)
    }
    const timer = setTimeout(() => { finish(undefined) }, SETTINGS_WAIT_MS)
    const stop = form.subscribe(() => {
      const next = form.getSnapshot()
      if (next.status !== 'loading') finish(next.value?.operator)
    })
  })
}

/**
 * Resolve the operator a conversation created now runs on.
 * @param scope - the session Remote namespace and the settings forms.
 * @param scope.session - the `remote.session` namespace, when it is mounted.
 * @param scope.configForms - the shared settings forms, when the settings client is mounted.
 * @returns the operator id, or undefined for the DreamVerse loop.
 */
export async function resolveNewOperator(
  scope: { session?: OperatorRemote['session'] | undefined; configForms?: { get(name: string): OperatorSettingsForm } | undefined },
): Promise<string | undefined> {
  if (scope.session === undefined || scope.configForms === undefined) return undefined
  const saved = await savedOperator(scope.configForms.get(OPERATOR_SETTINGS_NAMESPACE))
  if (saved === undefined || saved === DREAMVERSE_OPERATOR) return undefined
  return operatorForNewConversation(saved, await loadOperators({ session: scope.session }))
}

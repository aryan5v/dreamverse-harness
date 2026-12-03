/**
 * The host operations the subscription cards share: reading and writing one `llm-pi-ai` route through the revisioned
 * settings form, and storing the credential the route names through the credential service. Secrets only travel to
 * `credentials.set`; nothing here returns one.
 *
 * @module @dv/ui-subscriptions/host
 */
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'

/** The `llm-pi-ai` fields a card reads. */
export interface PiAiRoutes {
  providers: Record<string, { apiKeyEnv?: unknown; displayName?: unknown }>
}

/** What a card reads of one route. `apiKeyEnv` is the credential reference the route names. */
export interface RouteView {
  apiKeyEnv: string | undefined
  displayName: string | undefined
}

/** The operations a card performs against the host. */
export interface SubscriptionHost {
  /**
   * Read one route once the settings have loaded.
   * @param provider - the route id.
   * @param signal - cancels the wait.
   * @returns the route, or null when the settings hold none or are unavailable.
   */
  route(provider: string, signal: AbortSignal): Promise<RouteView | null>
  /**
   * Replace one route.
   * @param provider - the route id.
   * @param profile - the route's profile.
   * @throws when the settings are unavailable or changed elsewhere.
   */
  setRoute(provider: string, profile: Readonly<Record<string, string>>): Promise<void>
  /**
   * Remove one route.
   * @param provider - the route id.
   * @throws when the settings are unavailable or changed elsewhere.
   */
  unsetRoute(provider: string): Promise<void>
  /**
   * Whether a credential reference resolves to a value now.
   * @param ref - the reference name.
   */
  configured(ref: string): Promise<boolean>
  /**
   * Store a credential value.
   * @param ref - the reference name.
   * @param value - the secret.
   * @throws when the host refuses the write.
   */
  store(ref: string, value: string): Promise<void>
  /**
   * Delete a credential reference.
   * @param ref - the reference name.
   * @throws when the host refuses the write.
   */
  remove(ref: string): Promise<void>
}

/** The remote credential methods the host binds. */
export interface CredentialRemote {
  describe(refs: string[]): Promise<{ ok: true; value: Record<string, { configured: boolean } | undefined> } | { ok: false }>
  set(ref: string, value: string): Promise<{ ok: boolean }>
  unset(ref: string): Promise<{ ok: boolean }>
}

type RoutesSnapshot = ConfigFormSnapshot<PiAiRoutes>

/**
 * Wait until a settings form has left `loading`.
 * @param form - the form.
 * @param signal - cancels the wait.
 * @returns the first snapshot that is `ready` or `unavailable`.
 */
function settled(form: ConfigForm<PiAiRoutes>, signal: AbortSignal): Promise<RoutesSnapshot> {
  return new Promise((resolve, reject) => {
    const stop = (): void => { unsubscribe(); signal.removeEventListener('abort', onAbort) }
    const check = (): void => {
      const snapshot = form.getSnapshot()
      if (snapshot.status === 'loading') return
      stop()
      resolve(snapshot)
    }
    const onAbort = (): void => { stop(); reject(new Error('The read was cancelled.')) }
    const unsubscribe = form.subscribe(check)
    signal.addEventListener('abort', onAbort)
    if (signal.aborted) onAbort()
    else check()
  })
}

/**
 * Bind the card operations to the host services.
 * @param form - the `llm-pi-ai` settings form.
 * @param credentials - the remote credential methods.
 * @returns the operations.
 */
export function createSubscriptionHost(form: ConfigForm<PiAiRoutes>, credentials: CredentialRemote): SubscriptionHost {
  const write = async (op: Parameters<ConfigForm<PiAiRoutes>['mutate']>[0]): Promise<void> => {
    const state = form.getSnapshot()
    if (state.status !== 'ready' || !state.writable) throw new Error('Model settings are unavailable.')
    if (!await form.mutate(op, state.revision)) throw new Error('Model settings changed. Try again.')
  }
  return {
    async route(provider, signal) {
      const snapshot = await settled(form, signal)
      const profile = snapshot.status === 'ready' ? snapshot.value?.providers[provider] : undefined
      if (profile === undefined) return null
      return {
        apiKeyEnv: typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv !== '' ? profile.apiKeyEnv : undefined,
        displayName: typeof profile.displayName === 'string' && profile.displayName !== '' ? profile.displayName : undefined,
      }
    },
    setRoute: (provider, profile) => write([{ op: 'set', path: ['providers', provider], value: { ...profile } }]),
    unsetRoute: provider => write([{ op: 'unset', path: ['providers', provider] }]),
    async configured(ref) {
      const response = await credentials.describe([ref])
      return response.ok && response.value[ref]?.configured === true
    },
    async store(ref, value) {
      if (!(await credentials.set(ref, value)).ok) throw new Error('Could not store the credential.')
    },
    async remove(ref) {
      if (!(await credentials.unset(ref)).ok) throw new Error('Could not remove the credential.')
    },
  }
}

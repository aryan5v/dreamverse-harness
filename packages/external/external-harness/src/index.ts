/**
 * Service Definition for the external-harness capability seam
 * (`ctx.externalHarness`): a named-provider registry for conversations whose
 * turns are produced by an outside coding harness. The package owns the
 * registry and the normalized provider contract; concrete providers
 * (`@deepseek-ai/dsh-external-harness-claude`, …) and the operator consumer
 * (`@deepseek-ai/dsh-operator-external`) are separate packages.
 *
 * Multiple providers coexist: each registers under a unique name and the
 * operator plugin composes one conversation operator per provider.
 *
 * @module @deepseek-ai/dsh-external-harness
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { ExternalHarnessProvider } from './types.ts'

export type * from './types.ts'
export { LocalCli, cliSearchPath, parseVersion, stripAnsi, subprocessCliHost } from './cli.ts'
export type { LocalCliAuth, LocalCliHost, LocalCliRunResult, LocalCliSpec } from './cli.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    externalHarness: ExternalHarnessService
  }

  interface Events {
    /**
     * A provider became resolvable in the registry. Consumers that register
     * per-provider contributions use this notification to cover providers
     * mounted after themselves.
     * @param provider - the registered provider.
     * @mode emit
     */
    'external-harness/provider-added'(provider: ExternalHarnessProvider): void
    /**
     * A provider left the registry. Runs already returned to their holders
     * remain owner-disposed; later starts naming this provider reject.
     * @param name - the provider name that no longer resolves.
     * @mode emit
     */
    'external-harness/provider-removed'(name: string): void
  }
}

/**
 * Registry of external-harness providers (`ctx.externalHarness`). Registration
 * is effect-scoped and HMR safe: disposing the returned disposer withdraws the
 * provider and emits {@link Events `external-harness/provider-removed`}.
 */
export class ExternalHarnessService extends Service {
  private readonly byName = new Map<string, ExternalHarnessProvider>()

  constructor(ctx: Context) {
    super(ctx, 'externalHarness')
  }

  /**
   * Register a provider under its name.
   * @param provider - the trusted provider implementation.
   * @returns the exact Cordis effect disposer that withdraws the provider.
   * @throws when a provider with the same name is already registered.
   */
  registerProvider(provider: ExternalHarnessProvider): () => void {
    const name = provider.name
    // oxlint-disable-next-line typescript/no-misused-promises -- synchronous disposer
    return this.ctx.effect(function* (this: ExternalHarnessService) {
      if (this.byName.has(name)) {
        throw new Error(`an external harness provider named "${name}" is already registered`)
      }
      this.byName.set(name, provider)
      yield () => {
        this.byName.delete(name)
        this.ctx.emit('external-harness/provider-removed', name)
      }
      // A throwing added-listener unwinds the yielded rollback, matching the
      // repository's fail-loud registration semantics.
      this.ctx.emit('external-harness/provider-added', provider)
    }.bind(this), 'externalHarness.registerProvider()')
  }

  /**
   * Look up a provider by name.
   * @param name - the provider name.
   * @returns the provider, or undefined when absent.
   */
  get(name: string): ExternalHarnessProvider | undefined {
    return this.byName.get(name)
  }

  /**
   * List registered provider names in insertion order.
   * @returns a fresh array; mutating it does not affect the registry.
   */
  list(): string[] {
    return [...this.byName.keys()]
  }

  /**
   * List registered providers in insertion order.
   * @returns a fresh array; mutating it does not affect the registry.
   */
  providers(): ExternalHarnessProvider[] {
    return [...this.byName.values()]
  }
}

export default ExternalHarnessService

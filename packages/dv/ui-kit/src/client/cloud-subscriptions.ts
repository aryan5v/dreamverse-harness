/**
 * Subscription cards of the Models page: services the user already pays for, connected with a token or a sign-in
 * instead of an API key. A plugin registers one card per provider through `ctx.dvSubscriptions`; the shell lists
 * connected cards under "Your connections" and offers the others in the add drawer.
 *
 * @module @dv/ui-kit/cloud-subscriptions
 */
import type { ComponentType } from 'react'
import type { PickText } from './locale.ts'
import type { Registry } from './registries.ts'

/** What a connected subscription serves. */
export type SubscriptionRole = 'llm'

/**
 * Whether a subscription works. `connected` carries an optional account label to show beside the name;
 * `attention` means the card is set up but cannot work yet, with the sentence that says why.
 */
export type SubscriptionStatus = { state: 'missing' }
  | { state: 'connected'; account?: string }
  | { state: 'attention'; message: string }

/** What the shell hands the card's connect panel. */
export interface SubscriptionPanelProps {
  /** Call after the card connected or disconnected, so the shell reads the status again. */
  onChanged(this: void): void
  /** Close the drawer that shows the panel. */
  onClose(this: void): void
}

/** One subscription a user can connect, with the panel that connects it. */
export interface SubscriptionCard {
  id: string
  name: string
  /** The provider's mark, drawn in `currentColor` at the given pixel size. */
  logo: ComponentType<{ size: number }>
  /**
   * One sentence that says what connecting gives.
   * @param text - picks the Chinese or English string of a pair.
   */
  description(this: void, text: PickText): string
  provides: readonly SubscriptionRole[]
  /**
   * The LLM route ids (`llm-pi-ai` providers) this card configures. The Models page shows the route as this card
   * while it is connected and hides the route's own directory row, so one provider is one entry.
   */
  routes: readonly string[]
  /**
   * Read whether the subscription works.
   * @param signal - cancels the read.
   */
  status(this: void, signal: AbortSignal): Promise<SubscriptionStatus>
  /** Remove the connection. Settings the user made for another credential stay untouched. */
  disconnect(this: void): Promise<void>
  /** The connect and disconnect UI the add drawer shows. */
  Panel: ComponentType<SubscriptionPanelProps>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    dvSubscriptions: Registry<SubscriptionCard>
  }
}

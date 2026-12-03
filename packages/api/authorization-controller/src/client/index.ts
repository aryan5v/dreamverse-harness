/**
 * Browser half of the authorization controller. It mounts the `authorization`
 * Remote this package generates and re-exports the reusable sign-in store and
 * wire frame types a configuration surface renders a flow from. The Host
 * controller and the credential store stay on the other side of that Remote.
 * @module @deepseek-ai/dsh-api-authorization-controller/client
 */
import type { Context } from '@deepseek-ai/cordis'
import authorizationRemote from '@deepseek-ai/dsh-api-authorization-controller/remote'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSignInStore, SignInStore, signInKey } from './sign-in.ts'
import type { AuthorizationRemote, OpenSignInPrompt, SignInAttempt, SignInState } from './sign-in.ts'
import type {
  AuthorizationAttemptFrame, AuthorizationBeginRequest, AuthorizationFlowView, AuthorizationNotice,
  AuthorizationPromptId, AuthorizationPromptView,
} from '../types.ts'

export { createSignInStore, SignInStore, signInKey }
export type { AuthorizationRemote, OpenSignInPrompt, SignInAttempt, SignInState }
export type {
  AuthorizationAttemptFrame, AuthorizationBeginRequest, AuthorizationFlowView, AuthorizationNotice,
  AuthorizationPromptId, AuthorizationPromptView,
}
export type {
  AuthorizationMethod, AuthorizationPromptOption, AuthorizationStatus, CredentialKey,
} from '../types.ts'

/** Required service: the typed Client Remote mount. */
export const inject = ['remote']

/**
 * Mount this package's `authorization` Remote namespace.
 * @param ctx - client runtime owning the gateway Remote.
 * @returns disposer that withdraws the Remote namespace.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  return ctx.remote.$mount(authorizationRemote)
}

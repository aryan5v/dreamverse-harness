/** The ChatGPT sign-in card of the Models page: the one way to give the `openai-codex` LLM route a ChatGPT login. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: declares the `authorization` Remote namespace that the authorization controller's client mounts.
import type {} from '@deepseek-ai/dsh-api-authorization-controller/remote'
import type {} from '@dv/ui-kit/cloud-subscriptions.ts'
import { chatGptCard, enableChatGptRoute } from './chatgpt.tsx'
import { createSubscriptionHost, type PiAiRoutes } from './host.ts'
import { createChatGptSignIn } from './sign-in.ts'

export const inject = ['dvSubscriptions', 'configForms', 'remote']

/**
 * Register the ChatGPT card once the host's authorization namespace is ready; it leaves with the namespace.
 * @param ctx - the browser context.
 */
export function apply(ctx: Context): void {
  const host = createSubscriptionHost(ctx.configForms.get<PiAiRoutes>('llm-pi-ai'))
  ctx.inject(['remote.authorization'], (scope) => {
    const signIn = createChatGptSignIn(scope.remote.authorization, () => enableChatGptRoute(host))
    scope.effect(() => ctx.dvSubscriptions.register(chatGptCard(host, signIn, true)), 'subscriptions: chatgpt')
    scope.effect(() => () => { signIn.dispose() }, 'subscriptions: sign-in')
  })
}

/** The subscription cards of the Models page: Claude, ChatGPT and OpenCode Go. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: declares the `authorization` Remote namespace that the authorization controller's client mounts.
import type {} from '@deepseek-ai/dsh-api-authorization-controller/remote'
import type {} from '@dv/ui-kit/cloud-subscriptions.ts'
import { chatGptCard, enableChatGptRoute } from './chatgpt.tsx'
import { claudeCard } from './claude.ts'
import { createSubscriptionHost, type PiAiRoutes } from './host.ts'
import { openCodeGoCard } from './opencode-go.ts'
import { createChatGptSignIn } from './sign-in.ts'

export const inject = ['dvSubscriptions', 'configForms', 'remote', 'remote.credentials', 'remote.llm']

/**
 * Register the three subscription cards.
 * @param ctx - the browser context.
 */
export function apply(ctx: Context): void {
  const host = createSubscriptionHost(ctx.configForms.get<PiAiRoutes>('llm-pi-ai'), {
    describe: async refs => await ctx.remote.credentials.describe(refs),
    set: async (ref, value) => await ctx.remote.credentials.set(ref, value),
    unset: async ref => await ctx.remote.credentials.unset(ref),
  })
  const cards = [
    claudeCard(host),
    openCodeGoCard(host, async (request) => {
      const response = await ctx.remote.llm.discoverModels('llm-pi-ai', request)
      return { ok: response.ok }
    }),
  ]
  for (const card of cards) ctx.effect(() => ctx.dvSubscriptions.register(card), `subscriptions: ${card.id}`)
  // ChatGPT sign-in needs the authorization controller's Remote namespace, which its own client plugin mounts. The card
  // registers once that namespace is ready and leaves with it.
  ctx.inject(['remote.authorization'], (scope) => {
    const signIn = createChatGptSignIn(scope.remote.authorization, () => enableChatGptRoute(host))
    scope.effect(() => ctx.dvSubscriptions.register(chatGptCard(host, signIn, true)), 'subscriptions: chatgpt')
    scope.effect(() => () => { signIn.dispose() }, 'subscriptions: sign-in')
  })
}

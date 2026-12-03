/** The subscription cards of the Models page: Claude, ChatGPT and OpenCode Go. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@dv/ui-kit/cloud-subscriptions.ts'
import { chatGptCard, enableChatGptRoute } from './chatgpt.tsx'
import { claudeCard } from './claude.ts'
import { createSubscriptionHost, type PiAiRoutes } from './host.ts'
import { openCodeGoCard } from './opencode-go.ts'
import { createChatGptSignIn, type AuthorizationRemote } from './sign-in.ts'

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
  // The authorization controller is optional: a host without it reports the ChatGPT card as unavailable.
  const authorization = (ctx.remote as { authorization?: AuthorizationRemote }).authorization
  const signIn = createChatGptSignIn(authorization, () => enableChatGptRoute(host))
  const cards = [
    claudeCard(host),
    chatGptCard(host, signIn, authorization !== undefined),
    openCodeGoCard(host, async (request) => {
      const response = await ctx.remote.llm.discoverModels('llm-pi-ai', request)
      return { ok: response.ok }
    }),
  ]
  for (const card of cards) ctx.effect(() => ctx.dvSubscriptions.register(card), `subscriptions: ${card.id}`)
  ctx.effect(() => () => { signIn.dispose() }, 'subscriptions: sign-in')
}

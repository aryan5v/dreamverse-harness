/** The OpenCode Go card: an API key for the `opencode-go` route. */
import type { SubscriptionCard } from '@dv/ui-kit/cloud-subscriptions.ts'
import type { SubscriptionHost } from './host.ts'
import { createKeyCard, type KeySpec } from './KeyPanel.tsx'
import { OpenCodeLogo } from '@dv/ui-kit/brand-marks.tsx'

/** The pi-ai route OpenCode Go serves. */
export const OPENCODE_ROUTE = 'opencode-go'
/** The credential reference of the key. */
export const OPENCODE_REF = 'OPENCODE_API_KEY'
const OPENCODE_KEY_URL = 'https://opencode.ai/auth'
const OPENCODE_MODELS_URL = 'https://opencode.ai/zen/go/v1'

/** The operation that lists models with a candidate key. */
export type DiscoverModels = (request: { api: string; baseURL: string; apiKey: string }) => Promise<{ ok: boolean }>

/**
 * Build the OpenCode Go card.
 * @param host - the host operations.
 * @param discover - lists the provider's models with a candidate key, which checks the key.
 * @returns the card.
 */
export function openCodeGoCard(host: SubscriptionHost, discover: DiscoverModels): SubscriptionCard {
  const spec: KeySpec = {
    route: OPENCODE_ROUTE,
    ref: OPENCODE_REF,
    name: 'OpenCode Go',
    instructions: text => ({
      lead: text('粘贴你的 OpenCode Go API 密钥。', 'Paste your OpenCode Go API key.'),
      link: { href: OPENCODE_KEY_URL, label: text('从 OpenCode 获取密钥', 'Get a key from OpenCode') },
    }),
    tokenLabel: text => text('API 密钥', 'API key'),
    tokenPlaceholder: 'sk-…',
    accountLabel: false,
    validate: (value, text) => /\s/.test(value) ? text('API 密钥不含空格。请检查粘贴的内容。', 'An API key has no spaces. Check what you pasted.') : null,
    check: async (value, text) => {
      const answer = await discover({ api: 'openai-completions', baseURL: OPENCODE_MODELS_URL, apiKey: value })
      return answer.ok
        ? { message: text('密钥有效。', 'Key works.'), problem: false }
        : { message: text('OpenCode 未接受此密钥。', 'OpenCode did not accept this key.'), problem: true }
    },
  }
  return createKeyCard(host, spec, {
    id: 'opencode-go', logo: OpenCodeLogo,
    description: text => text('使用你的 OpenCode Go 订阅运行 DreamVerse。', 'Run DreamVerse on your OpenCode Go subscription.'),
  })
}

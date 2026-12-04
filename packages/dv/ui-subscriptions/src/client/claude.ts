/** The Claude subscription card: a token from `claude setup-token`, used as the `anthropic` route's credential. */
import type { SubscriptionCard } from '@dv/ui-kit/cloud-subscriptions.ts'
import type { SubscriptionHost } from './host.ts'
import { createKeyCard, type KeySpec } from './KeyPanel.tsx'
import { ClaudeLogo } from '@dv/ui-kit/brand-marks.tsx'

/** The pi-ai route a Claude subscription token authenticates. */
export const CLAUDE_ROUTE = 'anthropic'
/** The credential reference that keeps a subscription token apart from an API key. */
export const CLAUDE_REF = 'ANTHROPIC_OAUTH_TOKEN'
/** The prefix of a token `claude setup-token` prints. */
export const CLAUDE_TOKEN_PREFIX = 'sk-ant-oat01-'
/** The command that prints the token. */
export const CLAUDE_COMMAND = 'claude setup-token'

const spec: KeySpec = {
  route: CLAUDE_ROUTE,
  ref: CLAUDE_REF,
  name: 'Claude',
  instructions: text => ({
    lead: text('在你的电脑上运行此命令，并粘贴它打印的令牌：', 'Run this on your computer, then paste the token it prints:'),
    command: CLAUDE_COMMAND,
  }),
  tokenLabel: text => text('Claude 令牌', 'Claude token'),
  tokenPlaceholder: `${CLAUDE_TOKEN_PREFIX}…`,
  accountLabel: true,
  validate: (value, text) => value.startsWith(CLAUDE_TOKEN_PREFIX) ? null
    : text(`令牌应以 ${CLAUDE_TOKEN_PREFIX} 开头。请粘贴 claude setup-token 打印的内容。`,
      `The token starts with ${CLAUDE_TOKEN_PREFIX}. Paste what claude setup-token prints.`),
}

/**
 * Build the Claude card.
 * @param host - the host operations.
 * @returns the card.
 */
export function claudeCard(host: SubscriptionHost): SubscriptionCard {
  return createKeyCard(host, spec, {
    id: 'claude', logo: ClaudeLogo,
    description: text => text('使用你的 Claude 订阅运行 DreamVerse。', 'Run DreamVerse on your Claude subscription.'),
  })
}

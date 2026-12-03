---
description: "Connect a Claude, ChatGPT or OpenCode Go subscription on the DreamVerse Settings → Models page and use its models as the operator LLM. Use this page for the cards, the settings they write, and the host requirements."
kind: "package-reference"
---

# @dv/ui-subscriptions

English | [中文](README.zh.md)

## Summary

Connect a Claude, ChatGPT or OpenCode Go subscription on the DreamVerse Settings → Models page and use its models as the operator LLM. Use this page for the cards, the settings they write, and the host requirements.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

In **Settings → Models**, pick a card under **Subscriptions** in **Add a connection**. A connected subscription is one row under **Your connections** with its status and **Disconnect**, and its models appear in the model table and the composer's LLM picker like those of any other LLM provider.

- **Claude.** Run `claude setup-token` on your computer, copy the token (`sk-ant-oat01-…`) into the password field, and optionally name the account. **Connect** writes the `anthropic` route of `llm-pi-ai` with `apiKeyEnv: ANTHROPIC_OAUTH_TOKEN`, then stores the token under that reference. The label becomes the route's `displayName`. The token is never shown again. If the `anthropic` route already uses another credential, such as an API key, the card asks before replacing it. **Disconnect** removes the route only while it uses `ANTHROPIC_OAUTH_TOKEN`, then removes the token.
- **ChatGPT.** **Sign in with ChatGPT** starts the host's `llm-pi-ai/openai-codex` authorization flow, shows its page link and code, and writes the `openai-codex` route once the flow settles as authorized. **Sign out** signs out of the flow, then removes the route. The card reads `Sign in with ChatGPT is not available on this host.` while the host does not mount the Remote `authorization` namespace.
- **OpenCode Go.** Paste an API key. **Check key** lists models with the candidate key without saving it. **Connect** writes the `opencode-go` route with `apiKeyEnv: OPENCODE_API_KEY`, then stores the key.

<a id="understand-the-implementation"></a>
## Understand the implementation

Each card is a `SubscriptionCard` registered on `ctx.dvSubscriptions` ([`@dv/ui-kit/cloud-subscriptions.ts`](../ui-kit/src/client/cloud-subscriptions.ts)); `@dv/ui-shell` draws the rows and tiles and shows a route as its card while the card is connected. Route writes go through the revision-fenced `llm-pi-ai` config form and credential writes through the Remote `credentials` namespace, in that order. Claude and OpenCode Go share one panel and one set of route operations (`KeyPanel.tsx`, `host.ts`). The ChatGPT card talks to the Remote `authorization` namespace of the authorization controller (PR #94) through the local interface in `sign-in.ts`; that file is the only place to change when the controller package is wired in.

<a id="further-exploration"></a>
## Further Exploration

See the [Claude Code authentication guide](https://docs.claude.com/en/docs/claude-code/authentication) for `claude setup-token`.

<a id="model-experience"></a>
## Model Experience

### Request context and condition

#### What the model sees

The cards add no prompt. Requests on the `anthropic` route with a subscription token carry pi-ai's Claude Code identity system block, which is part of the adapter and appears in the session log with the rest of the request.

#### Token effect

The Claude Code identity block adds a short fixed system prefix to each request on a subscription-token route.

#### KV Cache effect

The prefix is constant per route, so it does not break prefix caching within a session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Anthropic or OpenAI may refuse a subscription from a client other than their own tools; the card reports a connected route even if the first request is then refused.
- The ChatGPT card needs the authorization controller on the host and its `llm-pi-ai/openai-codex` flow in the controller allowlist.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context</summary>

Specs use in-memory host and authorization doubles. No real subscription has been exercised in this setup.

</details>

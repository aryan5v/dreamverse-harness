---
description: "Sign in with ChatGPT on the DreamVerse Settings → Models page so the director LLM can use the openai-codex route. Use this page for the card, the setting it writes, and the host requirements."
kind: "package-reference"
---

# @dv/ui-subscriptions

English | [中文](README.zh.md)

## Summary

Sign in with ChatGPT on the DreamVerse Settings → Models page so the director LLM can use the `openai-codex` route. Use this page for the card, the setting it writes, and the host requirements.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

In **Settings → Models**, pick **ChatGPT** among the LLM providers in **Add a connection**. **Sign in with ChatGPT** starts the host's `llm-pi-ai/openai-codex` authorization flow, shows its page link and code, and writes the `openai-codex` route once the flow settles as authorized. The connected sign-in is one row under **Your connections** with its status and **Disconnect**, and its models appear in the model table and the composer's LLM picker like those of any other LLM provider. **Sign out** signs out of the flow, then removes the route. The card reads `Sign in with ChatGPT is not available on this host.` while the host does not mount the Remote `authorization` namespace.

This card is the only way to give the `openai-codex` route a ChatGPT login. A Claude subscription token (`claude setup-token`) or an OpenCode Go key goes into the `anthropic` or `opencode-go` row of the LLM providers. Conversations that run on Claude Code, Codex, or OpenCode use each CLI's own sign-in instead, shown under **Coding agents** ([`@dv/ui-shell`](../ui-shell/README.md)).

<a id="understand-the-implementation"></a>
## Understand the implementation

The card is a `SubscriptionCard` registered on `ctx.dvSubscriptions` ([`@dv/ui-kit/cloud-subscriptions.ts`](../ui-kit/src/client/cloud-subscriptions.ts)) once the Remote `authorization` namespace is ready; `@dv/ui-shell` draws its row and its tile and shows the route as the card while the card is connected. Route writes go through the revision-fenced `llm-pi-ai` config form (`host.ts`). The card talks to the authorization controller's Remote `authorization` namespace through the local interface in `sign-in.ts`.

<a id="model-experience"></a>
## Model Experience

None, as the card adds no prompt; requests on the `openai-codex` route are ordinary LLM requests recorded in the session log.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- OpenAI may refuse a subscription from a client other than its own tools; the card reports a connected route even if the first request is then refused.
- The card needs the authorization controller on the host and its `llm-pi-ai/openai-codex` flow in the controller allowlist.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer context</summary>

Specs use in-memory host and authorization doubles. No real subscription has been exercised in this setup.

</details>

---
description: "The claude-code external-harness provider over the official Claude Agent SDK, with MCP injection, partial streaming, and native permission modes."
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness-claude

English | [中文](README.zh.md)

## Summary

Registers the `claude-code` provider on `ctx.externalHarness`. Each `start(spec)` drives the user's installed Claude Code CLI through the official `@anthropic-ai/claude-agent-sdk`, passing the workspace, optional native `resume` id, MCP server, `allowedTools` wildcard, mapped permission mode, appended instructions, credential environment, and optional explicit CLI path. `includePartialMessages` yields live text and reasoning deltas; assistant `tool_use`, user `tool_result`, `result` usage, and API errors become the normalized event union; a `tool_use` named `mcp__<spec.mcp.name>__<tool>` carries `<tool>` as `mcpTool`. Native Claude Code settings and login stay authoritative.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Permission modes](#permission-modes)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider after the external-harness service and before the operator plugin:

```ts
import ExternalHarnessClaude from '@deepseek-ai/dsh-external-harness-claude'

await ctx.plugin(ExternalHarnessClaude, {
  credentialRef: 'ANTHROPIC_OAUTH_TOKEN',
  pathToClaudeCodeExecutable: '/usr/local/bin/claude',
})
```

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|
| `credentialRef` | `ANTHROPIC_OAUTH_TOKEN` | Credential reference resolved through `ctx.credentials` and exported to the CLI as `CLAUDE_CODE_OAUTH_TOKEN`; when it resolves to nothing, the user's own `claude` login is used |
| `pathToClaudeCodeExecutable` | SDK resolution | Explicit path to the Claude Code executable |

The provider never inspects `PATH` and never falls back to a different harness. Credential-shaped ambient variables are scrubbed before the explicit credential and `spec.env` are layered on top.

<a id="permission-modes"></a>
## Permission modes

| Operator level | Native mode | Approval behavior |
|---|---|---|
| `supervised` | `default` | `canUseTool` calls `spec.approve` for every tool call and never emulates a grant |
| `auto-edit` | `acceptEdits` | File edits are accepted without asking |
| `full` | `bypassPermissions` | Native checks are bypassed and `allowDangerouslySkipPermissions` is set |

<a id="model-experience"></a>
## Model Experience

Indirectly, through the normalized event union the operator records as Session events.

#### KV Cache effect

No direct effect; the SDK's own prompt caching is unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One query per turn** — each turn starts one SDK query and continues the thread with `resume`; mid-turn steering is not advertised.
- **Text blocks are not duplicated** — because `includePartialMessages` is always on, assistant message text and thinking blocks are dropped in favor of the streamed deltas; a future non-streaming mode must revisit this mapping.
- **CLI boot latency** — the first query can take a while on a cold host; the provider adds no separate startup timeout.
- **Claude Code's own tool search is left at its default** — the bundled Claude Code 2.1.263 defers MCP tool definitions behind its built-in tool search when `ENABLE_TOOL_SEARCH` is `true`, or under the default `auto` when they exceed 10% of the context window, and only for first-party Anthropic hosts; a server config's `alwaysLoad` opts out. The provider sets neither, and the parent's `ENABLE_TOOL_SEARCH` passes through. The MCP host's own deferral ([mcp-host](../../mcp/mcp-host/README.md#deferring-tools)) works for every harness and keeps the listing far below the `auto` threshold; `ENABLE_TOOL_SEARCH=true` would also defer the direct tools.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The mapping lives in `src/messages.ts` behind a narrow structural message interface, so recorded SDK message fixtures test it without a real API call. The SDK's default process spawn is used; the provider only owns the caller-abort listener and the `interrupt`/`close` teardown.

</details>

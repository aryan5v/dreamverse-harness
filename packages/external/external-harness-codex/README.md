---
description: "The codex external-harness provider over the official codex app-server JSON-RPC protocol, with MCP injection, streaming, native permission modes, and interactive approvals."
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness-codex

English | [中文](README.zh.md)

## Summary

Registers the `codex` provider on `ctx.externalHarness`. Each `start(spec)` spawns the installed `codex app-server --stdio` in the conversation's workspace through `ctx.subprocess`, completes the `initialize`/`initialized` handshake, creates a durable native thread or resumes the recorded one with `thread/resume`, and starts one turn. Per-thread `config.mcp_servers.<name> = { url, http_headers, tool_timeout_sec }` exposes the deployment's MCP endpoint, `developerInstructions` carries extra instructions, and the mapped approval and sandbox fields select the native permission level. Text, reasoning, command, file-change, and MCP tool activity become the normalized event union, and the app-server's four interactive approval requests are answered through `spec.approve` with native accept/decline decisions.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Permission modes](#permission-modes)
- [Approvals](#approvals)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider after the external-harness service and before the operator plugin:

```ts
import ExternalHarnessCodex from '@deepseek-ai/dsh-external-harness-codex'

await ctx.plugin(ExternalHarnessCodex, {
  codexHome: '/Users/me/.codex-work',
})
```

Authentication reuses the user's own Codex login (`codex login`). Setting `codexHome` exports `CODEX_HOME` for the child app-server and the status probes, which isolates an account without a separate credential flow. The provider reports the CLI's version, sign-in, and sign-in method through `cli` (`codex --version`, `codex login status`); its update command is `codex update` and its login command `codex login`. A turn fails before the app-server starts when no CLI is found or the CLI is signed out, with one sentence naming `codex login`.

An `mcpToolCall` item on the `spec.mcp.name` server becomes a `tool-call` named `mcp__<server>__<tool>` that carries the item's `tool` as `mcpTool`; an item on another server carries no `mcpTool`.

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|
| `codexHome` | user Codex login | Explicit Codex home directory exported to the app-server as `CODEX_HOME` for account isolation |
| `codexPath` | detected | Explicit path to the `codex` executable; when unset, `codex` is looked up on `PATH`, then in `searchDirectories` |
| `searchDirectories` | `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` | Directories searched after `PATH` |
| `probeTimeoutMs` | `10000` | Deadline of each status probe |
| `updateTimeoutMs` | `300000` | Deadline of `codex update` |
| `autoSandbox` | `danger-full-access` | Sandbox of the `auto` level: `danger-full-access` gives commands the whole machine; `workspace-write` confines them to the project and sends every escalation to the automatic reviewer |

`spec.env` entries layer over the configured home.

<a id="permission-modes"></a>
## Permission modes

| Operator level | `approvalPolicy` | `sandbox` | Approval behavior |
|---|---|---|---|
| `supervised` | `on-request` | `workspace-write` | Every native approval request calls `spec.approve` |
| `auto-edit` | `on-failure` | `workspace-write` | Sandboxed edits run without asking; the sandbox asks only when it refuses a command |
| `auto` | `on-request` with `approvalsReviewer: auto_review` | `autoSandbox` | Codex's automatic reviewer (the app-server form of `--approve-for-me`) decides every approval request; none reaches `spec.approve` |
| `full` | `never` | `danger-full-access` | Native checks are bypassed and no approval request is raised |

<a id="approvals"></a>
## Approvals

`item/commandExecution/requestApproval` and `item/fileChange/requestApproval` answer `accept` or `decline`; `item/permissions/requestApproval` grants the requested profile on allow and an empty profile on deny; `mcpServer/elicitation/request` answers `accept` or `decline`. `item/tool/requestUserInput` answers with an empty answer set, because the operator collects no interactive input.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the normalized event union the operator records as Session events.

#### KV Cache effect

No direct effect; Codex owns its own prompt caching.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One app-server per turn** — each turn spawns a fresh app-server and continues the durable thread with `thread/resume`; mid-turn steering is not advertised.
- **Non-interactive user input** — `item/tool/requestUserInput` answers empty rather than collecting answers, because the approval bridge returns only allow/deny.
- **`on-failure` compatibility** — `auto-edit` uses Codex's documented `on-failure` approval policy, which Codex 0.162.1 still accepts but its generated JSON schema no longer lists.
- **Automatic review under full access** — with the default `danger-full-access` sandbox, commands need no escalation, so the automatic reviewer sees only the requests Codex still raises (MCP elicitations, permission requests); `autoSandbox: workspace-write` routes every escape from the project through it instead.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The wire lives in `src/wire.ts` behind the shared `JsonRpcLineTransport`, so scripted JSON-RPC over `PassThrough` streams tests the handshake, notification folding, and every approval kind without a real app-server. Durable threads are required: a resumed conversation must be findable on disk under the same `CODEX_HOME`, so the provider does not request an ephemeral thread.

</details>

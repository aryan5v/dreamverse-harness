---
description: "The conversation operator over ctx.externalHarness: drives a Session turn on a registered harness and records its events as ordinary Session records."
kind: "package-service"
---

# @deepseek-ai/dsh-operator-external

English | [中文](README.zh.md)

## Summary

Registers one conversation operator per `ctx.externalHarness` provider. A Session whose durable `agentPreset` is `operator:<provider>` runs each turn on that harness: the operator opens `turn/start`, `user/message`, and `step/start`, starts one provider run with the Session's cwd, MCP grant, and stored native id, maps the normalized events onto `agent/assistant-stream`, `assistant/message`, `tool/call`, and `tool/result`, bridges approvals through `ctx.approval`, and closes `step/end` and `turn/end` with an explicit reason. Every chat-visible fact is a Session event.

## Table of Contents

- [Use this package](#use-this-package)
- [Turn mapping](#turn-mapping)
- [Approvals](#approvals)
- [MCP grant](#mcp-grant)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin after the external-harness service and any provider:

```ts
import OperatorExternal from '@deepseek-ai/dsh-operator-external'

await ctx.plugin(OperatorExternal, { permissionMode: 'supervised' })
```

The plugin writes no operator for a provider it already knows, covers providers mounted later through `external-harness/provider-added`, and removes every operator when its fiber unloads. Route a conversation to it with `agentPresetForOperator(providerName)` in the Session's `agentPreset`, and resume with the same durable value.

<a id="turn-mapping"></a>
## Turn mapping

| Provider event | Durable or live record |
|---|---|
| `turn-started` | live turn-started signal; a changed native id is appended as an ignorable `external-harness/native-session` event |
| `text-delta` / `reasoning-delta` | `agent/assistant-stream` start/chunk frames, then the assembled `assistant/message` |
| `message` | the same assistant stream as one whole text block |
| `tool-call` | `tool/call` with the harness name and raw arguments |
| `tool-result` | `tool/result` with `meta.externalHarness` and, when failed, an error identity |
| `turn-completed` | usage on the settled `assistant/message` |
| `error` | `agent/error` and a `turn/end` with the `error` reason |

Cancellation aborts the turn signal, waits for the harness's `turn-started` signal, calls `interrupt()`, settles every open tool call with an `EXTERNAL_HARNESS_UNSETTLED` result, and closes `turn/end` with the caller's abort cause. A turn whose stream produced visible text settles it as an interrupted `assistant/message`; one with no visible text settles an `assistant/attempt`.

<a id="approvals"></a>
## Approvals

In `supervised` mode the operator's `approve` bridge calls `ctx.approval.request({ agent, toolName, reason, signal })`. `allowed-once` maps to `allow`; every other outcome maps to `deny`. When no approval service is mounted, the bridge denies without prompting. The approval audit pair is therefore enclosed by the operator's open turn.

<a id="mcp-grant"></a>
## MCP grant

When a deployment mounts an `mcpHost` service, the operator mints one grant per conversation with `allow: name => name.startsWith('dv_')`, passes its URL and headers on every start spec, and revokes it when the conversation disposes. Without the service, the start spec carries `mcp: null` and the harness runs with only its native tools.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the ordinary Session events it appends, which the existing conversation surfaces render.

#### KV Cache effect

No direct effect; the operator assembles no DSH model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Steering is queued, not passed through** — a `steer` while a run is active is claimed by the next turn; no provider advertises mid-turn steering yet.
- **The pending inbox is in memory** — input queued while a turn runs is lost if the process exits before the turn claims it.
- **The native-id event is ignorable** — `external-harness/native-session` carries `ignorable: true`, so a runtime that does not declare the type skips it instead of refusing the log.
- **One provider per operator id** — two provider instances for the same harness need distinct names.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The operator composes the Session with `ctx.sessions.prepare`/`enter`/`announce` and the Agent with `ctx.agents.enter`/`announce`, mirroring the loop's transaction without depending on `dsh-agent-loop`. The assistant stream reuses the public `AssistantStreamAccumulator` and `BlockAssembler`, so a harness turn reconstructs exactly like a model turn.

</details>

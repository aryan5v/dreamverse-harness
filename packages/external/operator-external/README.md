---
description: "The conversation operator over ctx.externalHarness: drives a Session turn on a registered harness and records its events as ordinary Session records."
kind: "package-service"
---

# @deepseek-ai/dsh-operator-external

English | [中文](README.zh.md)

## Summary

Registers one conversation operator per `ctx.externalHarness` provider. A Session whose durable `agentPreset` is `operator:<provider>` runs each turn on that harness: the operator opens `turn/start`, `user/message`, and `step/start`, starts one provider run with the Session's cwd, MCP grant, and stored native id, maps the normalized events onto `agent/assistant-stream`, `assistant/message`, `tool/call`, and `tool/result`, bridges approvals through `ctx.approval`, and closes `step/end` and `turn/end` with an explicit reason. Every chat-visible fact is a Session event. Runs default to the harness's own automatic mode (`auto`); the MCP grant defers every tool outside `directTools`, so the harness pays for only those definitions on each request.

## Table of Contents

- [Use this package](#use-this-package)
- [Turn mapping](#turn-mapping)
- [Approvals](#approvals)
- [MCP grant](#mcp-grant)
- [Coding-agent CLI routes](#cli-routes)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin after the external-harness service and any provider:

```ts
import OperatorExternal from '@deepseek-ai/dsh-operator-external'

await ctx.plugin(OperatorExternal, {
  permissionMode: 'auto',
  toolExposure: 'deferred',
  directTools: ['skill', 'dv_proj_state', 'dv_shot_render'],
})
```

| Field | Default | Meaning |
|---|---|---|
| `permissionMode` | `auto` | Permission level passed to every provider run (`supervised`, `auto-edit`, `auto`, `full`); see [Approvals](#approvals) |
| `toolExposure` | `deferred` | `all` lists every tool the grant allows; `deferred` lists `directTools` plus the MCP host's `find_tools` and `call_tool` |
| `directTools` | `[]` | Tool names listed with full definitions under `deferred`; ignored under `all` |
| `harnessRoot` | detected | Directory the first-turn note names as the harness install; when unset, the directory above this package's first `node_modules` segment, else the nearest ancestor holding `pnpm-workspace.yaml` |

A `directTools` entry outside the grant filter (`dv_*` or `skill`) fails the plugin load with an error that names it. A name the conversation does not register is not listed.

The plugin writes no operator for a provider it already knows, covers providers mounted later through `external-harness/provider-added`, and removes every operator when its fiber unloads. Route a conversation to it with `agentPresetForOperator(providerName)` in the Session's `agentPreset`, and resume with the same durable value.

<a id="turn-mapping"></a>
## Turn mapping

| Provider event | Durable or live record |
|---|---|
| `turn-started` | live turn-started signal; a changed native id is appended as an ignorable `external-harness/native-session` event |
| `text-delta` / `reasoning-delta` | `agent/assistant-stream` start/chunk frames, then the assembled `assistant/message` |
| `message` | the same assistant stream as one whole text block |
| `tool-call` | `tool/call` with the harness name and raw arguments; a call that reached the MCP grant records the deployment tool, see [MCP grant](#mcp-grant) |
| `tool-result` | `tool/result` with `meta.externalHarness`, the harness name as `meta.harnessTool` when the recorded name differs, and, when failed, an error identity |
| `turn-completed` | usage on the settled `assistant/message` |
| `error` | `agent/error` and a `turn/end` with the `error` reason |

Cancellation aborts the turn signal, waits for the harness's `turn-started` signal, calls `interrupt()`, settles every open tool call with an `EXTERNAL_HARNESS_UNSETTLED` result, and closes `turn/end` with the caller's abort cause. A turn whose stream produced visible text settles it as an interrupted `assistant/message`; one with no visible text settles an `assistant/attempt`.

<a id="approvals"></a>
## Approvals

`auto` (the default) selects each harness's own automatic mode with machine-wide access: Claude Code's `auto` classifier mode, Codex's automatic reviewer, and OpenCode's allow-all ruleset; no request reaches the conversation. `full` bypasses native checks and is never the default.

In `supervised` mode the operator's `approve` bridge calls `ctx.approval.request({ agent, toolName, reason, signal })`. `allowed-once` maps to `allow`; every other outcome maps to `deny`. When no approval service is mounted, the bridge denies without prompting. The approval audit pair is therefore enclosed by the operator's open turn.

<a id="mcp-grant"></a>
## MCP grant

When a deployment mounts an `mcpHost` service, the operator mints one grant per conversation that allows the `dv_*` tools and the `skill` loader, passes its URL and headers on every start spec, and revokes it when the conversation disposes. Without the service, the start spec carries `mcp: null` and the harness runs with only its native tools.

Under `deferred` exposure the grant passes `direct: name => directTools.includes(name)` to [`mcpHost.open`](../../mcp/mcp-host/README.md#deferring-tools): the harness lists the direct tools plus `find_tools`, whose description names every deferred tool, and `call_tool`, which runs a deferred tool through the same pipeline and approval as a direct call. The DreamVerse bundle lists 16 direct tools; for its 70 exposed tools, the `tools/list` payload falls from 74,539 to 19,121 characters, about 18,600 to 4,800 tokens per harness request. A deferred tool costs one `find_tools` round trip before its first call in a conversation.

A provider sets `mcpTool` on a `tool-call` event that targets the grant's server, so the recorded `tool/call` names the deployment tool rather than the harness's prefixed name, and DreamVerse tool cards key on the same name as for a DSH-model call:

| Provider | Harness name | Recorded name |
|---|---|---|
| Claude Code | `mcp__<server>__dv_shot_render` | `dv_shot_render` |
| Codex | `mcp__<server>__dv_shot_render`, from the item's `server` and `tool` | `dv_shot_render` |
| OpenCode | `<server>_dv_shot_render`, with characters outside `[A-Za-z0-9_-]` in the server name replaced by `_` | `dv_shot_render` |

For `call_tool`, the recorded `tool/call` names the tool in the call's `name` and records its `arguments` (an empty object when absent). A `call_tool` input without a string `name` and a `find_tools` call are recorded under the gateway name. The harness's own name stays in the result's `meta.harnessTool`.

<a id="cli-routes"></a>
## Coding-agent CLI routes

When the host mounts `ctx.connection`, the plugin registers two authenticated Fetch routes over the providers that declare a `cli`:

| Route | Behavior |
|---|---|
| `GET /api/external-harness/clis` | `{ data: [{ id, displayName, installed, path?, version?, signedIn, plan?, loginCommand, updateCommand }] }` from each provider's cached status; `?refresh=1` probes again |
| `POST /api/external-harness/clis/update` | Body `{ "id": "<provider>" }`; runs that provider's fixed update command and answers `{ data: { ok, output, agent } }`. Concurrent requests for one provider share one run; any other body answers 400 |

No route accepts command text. A failed probe or update answers 500 with one fixed sentence and logs the cause on the host.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the ordinary Session events it appends, which the existing conversation surfaces render. The first turn of a conversation without a native thread opens with one `user/message` whose source is `{ kind: 'operator-external', form: 'instructions' }` and whose text is: `The app hosting this conversation runs from <root>, and its state and logs are in <DSH_HOME> (DSH_HOME). You may inspect and fix them, along with model servers and anything else on this machine, when the request needs it.` The note precedes the user's message in the prompt and in the log, adds about 50 tokens once per conversation, and is never repeated on a resumed native thread. The harness model sees the MCP grant's tool listing; `toolExposure` and `directTools` choose how many tool definitions that listing carries on every harness request ([MCP grant](#mcp-grant)).

#### KV Cache effect

No direct effect; the operator assembles no DSH model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Steering is queued, not passed through** — a `steer` while a run is active is claimed by the next turn; no provider advertises mid-turn steering yet.
- **The pending inbox is in memory** — input queued while a turn runs is lost if the process exits before the turn claims it.
- **The native-id event is ignorable** — `external-harness/native-session` carries `ignorable: true`, so a runtime that does not declare the type skips it instead of refusing the log.
- **One provider per operator id** — two provider instances for the same harness need distinct names.
- **The grant filter is fixed** — grants allow `dv_*` tools and `skill`; `directTools` selects among them and cannot widen the filter.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The operator composes the Session with `ctx.sessions.prepare`/`enter`/`announce` and the Agent with `ctx.agents.enter`/`announce`, mirroring the loop's transaction without depending on `dsh-agent-loop`. The assistant stream reuses the public `AssistantStreamAccumulator` and `BlockAssembler`, so a harness turn reconstructs exactly like a model turn.

</details>

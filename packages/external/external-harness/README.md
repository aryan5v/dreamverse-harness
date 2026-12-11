---
description: "The external-harness Service Definition: a named-provider registry and the normalized provider, run, and event contracts a conversation operator drives."
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness

English | [中文](README.zh.md)

## Summary

Defines `ctx.externalHarness`, the capability seam for conversations driven by an outside coding harness. A provider registers under a unique name and exposes its declared `resume`, `steer`, and `approvals` capabilities, an optional `cli` describing the CLI installed on the host, and one `start(spec)` operation that runs a single turn and yields a normalized event stream. The package owns the registry and the provider, run, and event contracts; concrete providers and the operator consumer are separate packages. Registration is effect-scoped, so disposing the contribution withdraws the provider.

## Table of Contents

- [Use this package](#use-this-package)
- [Provider contract](#provider-contract)
- [Event vocabulary](#event-vocabulary)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the service and register one provider per harness:

```ts
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'

await ctx.plugin(ExternalHarnessService)
const dispose = ctx.externalHarness.registerProvider({
  name: 'my-harness',
  displayName: 'My Harness',
  capabilities: { resume: true, steer: false, approvals: true },
  async start(spec) { /* return a run */ },
})
```

`registerProvider` returns the exact Cordis effect disposer; a duplicate name throws, and a throwing `external-harness/provider-added` listener rolls the registration back. `get(name)` returns one provider, `list()` returns names in insertion order, and `providers()` returns the values.

<a id="provider-contract"></a>
## Provider contract

`ExternalHarnessProvider.start(spec)` receives the resolved workspace, prompt, optional native resume id, permission mode, MCP grant, instructions, environment, abort signal, and approval bridge. It returns an `ExternalHarnessRun` exposing `nativeId()`, the normalized `events` stream, `interrupt()`, and `dispose()`. Providers own their process and connection teardown; the service stores no run state.

The operator resolves `permissionMode` once per deployment. A provider maps `supervised`, `auto-edit`, `auto`, and `full` onto its own native modes and must never emulate an unsupported mode; `supervised` asks `spec.approve` per tool call, and `auto` selects the harness's own automatic-review mode with access to the whole machine.

A provider that runs a host CLI sets `cli`: `status(refresh)` returns `{ installed, path?, version?, signedIn, plan? }` from cached read-only probes, `update()` runs the CLI's own update command, and `loginCommand`/`updateCommand` name the fixed commands. `plan` is a subscription or sign-in method label; email addresses and account ids are never carried. `LocalCli` implements this for the bundled providers: it looks up the configured path, else the bare command on `PATH` and then the configured well-known directories, runs `--version` and the sign-in probe through `ctx.subprocess` with a deadline, and its `ready(requireSignIn)` fails with one sentence naming the command to run when the CLI is missing or signed out.

<a id="event-vocabulary"></a>
## Event vocabulary

`ExternalHarnessEvent` is a closed union of `turn-started`, `text-delta`, `reasoning-delta`, `message`, `tool-call`, `tool-result`, `turn-completed`, and `error`. A provider emits either `text-delta`/`reasoning-delta` increments or one whole `message` for the same content, never both, so the operator can settle exactly one assistant message. A `tool-call` that targets the spec's MCP endpoint carries the endpoint's own tool name as `mcpTool`, without the harness's server-name prefix, so the operator can record the deployment tool.

<a id="model-experience"></a>
## Model Experience

None, as the registry records provider implementations and appends no model context of its own.

#### KV Cache effect

Registration does not alter model requests. Provider-owned events determine their own request-prefix effects through the operator.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Run state stays with the consumer** — the service stores no run, native id, or process ledger; `dsh-operator-external` owns turn bookkeeping and disposal.
- **One provider instance per name** — a deployment that needs several accounts per harness registers several providers under distinct names.
- **No steer passthrough** — the contract declares whether a harness accepts steering, but no current provider advertises it; the operator queues steering for the next turn.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The event union is deliberately smaller than a full conversation model: it carries only what the operator maps onto existing Session events and live assistant frames, so no client renderer needs a new node definition.

</details>

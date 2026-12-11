---
description: "The opencode external-harness provider: an owned `opencode serve` process group driven over the OpenCode HTTP API, with MCP injection, approval bridging, and an orphan ledger."
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness-opencode

English | [中文](README.zh.md)

## Summary

Registers the `opencode` provider on `ctx.externalHarness`. Each `start(spec)` spawns `opencode serve` as a detached process group on a free loopback port with a generated `OPENCODE_SERVER_PASSWORD`, waits for its health endpoint, records the process group in an owned-server ledger, creates or resumes a session, injects the MCP endpoint with `mcp.add`, and admits the prompt with `session.promptAsync`. The normalized event union comes from the `/event` stream: text and reasoning increments, tool calls and results, completion usage, and errors. Permission requests become `spec.approve` decisions answered with `permission.reply`. OpenCode keeps its own loop, model choice, permission rules, and stored sign-in.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [How a turn runs](#how-a-turn-runs)
- [Permission modes](#permission-modes)
- [Event mapping](#event-mapping)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider after the external-harness service and before the operator plugin:

```ts
import ExternalHarnessOpencode from '@deepseek-ai/dsh-external-harness-opencode'

await ctx.plugin(ExternalHarnessOpencode, {})
```

The provider runs the `opencode` installed on the host and reports its version and the providers it holds credentials for through `cli` (`opencode --version`, `opencode auth list`). Its update command is `opencode upgrade` and its login command `opencode auth login`.

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|
| `opencodePath` | detected | Explicit path to the `opencode` executable; when unset, `opencode` is looked up on `PATH`, then in `searchDirectories` |
| `searchDirectories` | `~/.opencode/bin`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` | Directories searched after `PATH` |
| `probeTimeoutMs` | `10000` | Deadline of each status probe |
| `updateTimeoutMs` | `300000` | Deadline of `opencode upgrade` |
| `credentialRef` | unset | Optional credential reference resolved through `ctx.credentials` and exported to the server as `OPENCODE_API_KEY`; unset or resolving to nothing runs the server on the user's own `opencode auth login` |
| `model` | OpenCode's own choice | Optional `provider/model` passed to session creation and prompting |
| `serverStartTimeoutMs` | `20000` | How long an owned server may take to answer its health endpoint |
| `ledgerDirectory` | `<tmpdir>/dsh-external-harness-opencode` | Directory holding one `<pgid>.json` entry per owned server |

The provider never connects to a server it did not spawn, so MCP injection cannot leak into a shared server. Credential-shaped ambient variables are scrubbed before the explicit credential and `spec.env` are layered on top.

<a id="how-a-turn-runs"></a>
## How a turn runs

`start(spec)` resolves the optional credential and the detected executable, failing with one sentence naming `opencode auth login` when no CLI is found or, without a resolved credential, `opencode auth list` shows no credential. It then reserves a free loopback port, spawns `opencode serve --hostname=127.0.0.1 --port=<port>` as a detached process group, and records it in the ledger before readiness so a crash between spawn and ready stays reapable. It then polls `/global/health` until the server answers or the timeout expires, failing loudly with the child's own output. The run creates a session (or reuses `spec.resumeId`), subscribes to `/event` before prompting, registers `spec.mcp` with `mcp.add`, and admits `spec.prompt` (with `spec.instructions` as the system prompt and the pinned model) through `session.promptAsync`.

`interrupt()` posts `session.abort`; `dispose()` closes the event subscription and kills the whole process group. Disposal is idempotent and runs on every terminal path.

<a id="permission-modes"></a>
## Permission modes

| Operator level | OpenCode ruleset | Approval behavior |
|---|---|---|
| `supervised` | `*` asks, read-only categories allowed | Every `permission.asked` calls `spec.approve` and answers `once` or `reject` |
| `auto-edit` | `*` asks, `edit` and read-only categories allowed | Edits proceed without asking; other requests still call `spec.approve` |
| `auto` | `*` allows | OpenCode has no automatic reviewer, so `auto` uses the most permissive ruleset; no requests reach the conversation |
| `full` | `*` allows | No requests reach the conversation |

The ruleset is ordered so a specific allow overrides the broad ask; the provider never synthesizes a mode the harness does not have.

<a id="event-mapping"></a>
## Event mapping

| OpenCode event | Normalized event |
|---|---|
| session creation | `turn-started` with the native session id |
| `message.part.updated` / `message.part.delta` text and reasoning | `text-delta` / `reasoning-delta`, emitting only the increment each frame adds |
| `message.part.updated` tool pending, running, completed, error | `tool-call` then `tool-result` with the harness output and error flag; a tool named `<server>_<tool>`, with characters outside `[A-Za-z0-9_-]` in `spec.mcp.name` replaced by `_`, carries `<tool>` as `mcpTool` |
| `message.updated` assistant tokens | summed into the `turn-completed` usage |
| `session.idle` | `turn-completed` with the accumulated usage |
| `session.error` | `error` with the harness error name and detail |
| `permission.asked` | answered through `spec.approve` and `permission.reply`, never surfaced as a model event |

<a id="model-experience"></a>
## Model Experience

Indirectly, through the normalized event union the operator records as Session events.

#### KV Cache effect

No direct effect; OpenCode's own prompt caching is unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Owned servers only** — the provider always spawns its own `opencode serve`; connecting to a user-supplied external server is not implemented, so the MCP grant is never injected into a possibly shared server.
- **Classic event family only** — the mapper consumes the classic `message.*`, `session.idle`, `session.error`, and `permission.asked` frames; the newer `session.next.*` family is ignored.
- **One server per turn** — each turn spawns and stops its own server, so first-token latency includes the server boot on every turn; a shared owned server with an idle TTL is a possible follow-up.
- **PID-reuse caveat** — the ledger identifies an orphan by its owning harness process id; a reused id could make an orphan look live until that process exits. The entry is still cleared on the next ownership change.
- **No Windows process-group kill** — the ledger and teardown signal POSIX process groups; on Windows the fallback kills only the direct child, so orphaned descendants are not reclaimed.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The OpenCode SDK is not used. `src/client.ts` issues the documented `fetch` routes with the server password in HTTP Basic (`opencode:<password>`); `src/events.ts` holds the pure event mapping behind narrow structural interface reads, so recorded frames test it without a live server. `src/ledger.ts` records each owned process group and reaps only entries whose owning harness process is gone. The specs drive a fake in-process HTTP server for the protocol paths and a fake executable shim for the spawn paths, so they need no real `opencode` binary.

</details>

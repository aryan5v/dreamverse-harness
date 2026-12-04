---
description: "Host-side MCP server: expose one live DSH session's tools to external agent harnesses over Streamable HTTP with revocable per-session bearer grants."
kind: "package-reference"
---

# @deepseek-ai/dsh-mcp-host

English | [中文](README.zh.md)

## Summary

`dsh-mcp-host` serves one live DSH session's tools to an external agent harness. `ctx.mcpHost.open(options)` mints an opaque bearer token bound to a session id and a tool allowlist, then returns the Streamable HTTP URL and `Authorization` header. The host keeps only the token's SHA-256 digest, answers `tools/list` from the session's filtered tool schemas, and runs `tools/call` through `ctx.tools.execute`. Tokens expire after an idle timeout, `revoke()` invalidates one grant, and disposal revokes all and closes the loopback listener. A grant with a `direct` predicate lists only the tools it accepts plus the `find_tools` and `call_tool` gateway tools, which reach the rest.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load the plugin wherever a live session's tools should be reachable from outside the harness, then open one grant per harness instance.

### Configuration

```yaml
- name: '@deepseek-ai/dsh-mcp-host'
  config:
    port: 0
    idleTimeoutMs: 1800000
    findToolsLimit: 20
```

`port` is the loopback TCP port; `0` (the default) requests an OS-assigned ephemeral port and `ctx.mcpHost.port` reads the bound value afterwards. The listener always binds `127.0.0.1`; there is no address field. `idleTimeoutMs` is the grant lifetime after the most recent authenticated request, defaulting to 30 minutes and validated between one second and 24 hours. `findToolsLimit` caps the search matches one `find_tools` call returns, defaulting to 20 and validated between 1 and 200.

### Opening a grant

```ts
const grant = ctx.mcpHost.open({
  sessionId,
  allow: name => name.startsWith('dv_') || name.startsWith('mcp__'),
  name: 'dreamverse',
})
// Point the external harness at grant.url with grant.headers.
process.env.MCP_SERVERS = JSON.stringify({ dreamverse: { url: grant.url, headers: grant.headers } })
// Later, when the harness exits:
grant.revoke()
```

`open` returns `{ url, headers, revoke }`. `headers` is `{ authorization: 'Bearer <token>' }`; the raw token never appears anywhere else. Every grant on one host shares the same URL and is distinguished only by the bearer token, so a harness that cannot attach headers cannot use this endpoint.

`allow` is applied to both listing and calling: a name it rejects is absent from `tools/list` and refused by `tools/call`. `name` is the MCP server name the harness displays and defaults to `dsh`.

<a id="deferring-tools"></a>
### Deferring tools

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-mcp-host'
import type { SessionId } from '@deepseek-ai/dsh-session'

declare const ctx: Context
declare const sessionId: SessionId

const grant = ctx.mcpHost.open({
  sessionId,
  allow: name => name.startsWith('dv_'),
  direct: name => ['dv_proj_state', 'dv_shot_render'].includes(name),
})
```

`direct` is optional. When it is absent, `tools/list` carries every allowed tool and the grant has no gateway tools. When it is present, `tools/list` carries the allowed tools that `direct` accepts plus two gateway tools, and every other allowed tool is deferred:

- `find_tools` takes `{ query?, names? }`. `query` matches its words, split on whitespace and underscores, case-insensitively against each deferred tool's name and description and returns `{ matches: [{ name, summary }], omitted? }` ranked by the number of matching words, at most `findToolsLimit` entries; `summary` is the description's first sentence. `names` returns `{ tools: [{ name, description, inputSchema }], unknown? }` for any allowed tool. Its description carries the names-only catalog of deferred tools, one line per underscore prefix such as `dv_timeline_*: clip_add, clip_move`.
- `call_tool` takes `{ name, arguments? }` and runs the named tool with the same allow check, `ctx.tools.execute` pipeline, approval behavior, and result conversion as a direct call. An invalid input or a tool the grant cannot run returns an MCP tool error that names the tool.

Deferral changes listing only: `allow` alone decides what a grant may call, so a deferred tool called directly by name still runs. A session tool named `find_tools` or `call_tool` makes `tools/list` fail for a grant with deferred tools, because the gateway would shadow it.

### Security model

- The endpoint binds loopback only; remote access is out of scope.
- Tokens carry 256 bits of entropy and are stored as SHA-256 digests, so the token table is not a credential store.
- A grant authorizes exactly the named session and the allowlisted tools; it grants no other session, no filesystem access, and no tool outside the filter.
- A request past authentication keeps the access it captured; `revoke()` refuses later requests without cancelling work already in flight.
- Disposal of the plugin clears every grant and closes the listener.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Activation builds one `createMcpHandler` Streamable HTTP handler and one `node:http` listener. Each HTTP request first authenticates its `Authorization: Bearer` header against the live grant table — refreshing that grant's idle deadline and dropping a timed-out grant — and only then reaches the MCP handler. The MCP factory receives the request's captured access through a `WeakMap` keyed by the per-request `AuthInfo` object, which the handler passes to the factory unchanged in both protocol eras (the SDK clones the `Request` for 2025-era traffic), so a grant revoked between authentication and handler construction produces a server that refuses both methods instead of leaking another grant's tools.

| Source | Responsibility |
|---|---|
| [`src/index.ts`](src/index.ts) | `McpHost` service: config, grants, bearer authentication, listener lifecycle |
| [`src/server.ts`](src/server.ts) | Per-request low-level MCP `Server`: `tools/list` and `tools/call` against one session |
| [`src/gateway.ts`](src/gateway.ts) | Deferred exposure: gateway tool definitions, the deferred catalog, `find_tools`, and `call_tool` input parsing |
| [`src/convert.ts`](src/convert.ts) | Tool-result to `CallToolResult` projection, including durable images |
| [`src/token.ts`](src/token.ts) | Token minting, hashing, and `Authorization` parsing |
| [`src/types.ts`](src/types.ts) | `McpHostGrant`, `McpHostOpenOptions`, and internal access records |

### Serving tools

`tools/list` resolves the live agent with `ctx.agents.get(sessionId)`, takes `ctx.tools.schemas(agent)`, filters by `allow`, and validates each definition with the MCP tool schema. A session with no live agent answers with an MCP error that names the condition.

`tools/call` re-checks the allowlist and the session's visible definitions before running `ctx.tools.execute({ callId, name, arguments, agent, signal })`, forwarding the MCP request's abort signal and the call id. A disallowed, missing, or unknown tool answers with an MCP `method not found` error; through `call_tool` the same refusal is an MCP tool error. The settled result is projected into an MCP `CallToolResult`: text blocks stay text, durable image references are read through `ctx.attachments` and sent as base64 image blocks, every other block becomes an explanatory text block, and a failed execution sets `isError`.

### Grant lifetime

Each authenticated request refreshes the grant's `lastUsedAt`; a request arriving after `idleTimeoutMs` of inactivity deletes the grant and receives `401 Unauthorized`. `revoke()` deletes the grant immediately. Plugin disposal clears the whole table, stops accepting connections, and closes the MCP handler so in-flight exchanges abort.

No runtime invariant companion is published: grants, access capture, and the tool filter are effect-owned state that the same request path reads and writes, so there is no independent observation to reconcile.

-----

<a id="further-exploration"></a>
## Further Exploration

- [MCP client](../mcp-client/README.md) — the opposite direction: harness tools calling external MCP servers.
- [Tools subsystem](../../../docs/subsystems/tools.md) — the registry whose execute pipeline every MCP call runs through.
- [Attachments](../../attachment/attachment/README.md) — durable image references that `tools/call` reads back as base64.

-----

<a id="model-experience"></a>
## Model Experience

### Gateway tools of a grant with deferred tools

#### What the model sees

The external harness's model sees the grant's `tools/list`: the session's direct tools with their registered definitions, plus `find_tools` and `call_tool` when any allowed tool is deferred. The `call_tool` description is "Run one tool this server provides but does not list. Read its input schema with find_tools first, then pass the tool name and its arguments." The `find_tools` description is the fixed text below followed by the deferred catalog, one `<prefix>_*: <member>, <member>` line per group. Results are JSON text: `find_tools` returns matches with first-sentence summaries or full definitions, and `call_tool` returns the named tool's converted result. The DSH model sees nothing from this package.

##### `find_tools` description before the catalog

```markdown
Search and describe the tools this server provides but does not list. Pass `query` to match words against tool names and descriptions, or `names` to read full descriptions and input schemas. Run a found tool with call_tool. Unlisted tools:
```

#### Token effect

The listing is sent on every harness request. For the DreamVerse tool set, listing all 70 exposed tools costs 74,539 characters (about 18,600 tokens at four characters per token); the DreamVerse bundle's 16 direct tools plus the gateway cost 19,121 characters (about 4,800 tokens), of which the two gateway definitions are 1,721. A deferred tool adds one `find_tools` call and result before its first call in a conversation; its schema then stays in that conversation's context.

#### KV Cache effect

The listing of a grant changes only when the session's tool set changes, so it stays a stable prefix of the harness's requests between turns. `find_tools` and `call_tool` results append to the harness conversation like any tool result. This package sends no DSH model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Loopback only.** The listener binds `127.0.0.1`; a harness on another machine cannot reach it without an external tunnel, which this package does not provide.
- **Tools only, no resources or prompts.** `tools/list` and `tools/call` are the complete surface; MCP resources, prompts, and subscriptions are not served.
- **One URL per host.** Every grant shares the endpoint and is distinguished by its bearer token, so an MCP client configuration that cannot attach an `Authorization` header cannot use the endpoint.
- **Deferred tools cost a round trip.** The harness model reads a deferred tool's schema through `find_tools` before its first call, and the harness's own interface shows the gateway tool name; the operator records the named tool ([operator-external](../../external/operator-external/README.md#mcp-grant)).
- **Revocation does not cancel in-flight work.** A request that authenticated before `revoke()` finishes under the access it captured.
- **Approval requires an open DSH turn.** A tool whose pipeline asks for approval blocks on `ctx.approval.request`, which needs an open turn in the bound session; an operator that only exposes MCP while no turn is open must keep the turn open itself.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

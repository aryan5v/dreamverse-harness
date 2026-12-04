---
description: "Host-side MCP server: expose one live DSH session's tools to external agent harnesses over Streamable HTTP with revocable per-session bearer grants."
kind: "package-reference"
---

# @deepseek-ai/dsh-mcp-host

English | [中文](README.zh.md)

## Summary

`dsh-mcp-host` serves one live DSH session's tools to an external agent harness. `ctx.mcpHost.open(options)` mints an opaque bearer token bound to a session id and a tool allowlist, then returns the Streamable HTTP URL and `Authorization` header. The host keeps only the token's SHA-256 digest, answers `tools/list` from the session's filtered tool schemas, and runs `tools/call` through `ctx.tools.execute`. Tokens expire after an idle timeout, `revoke()` invalidates one grant, and disposal revokes all and closes the loopback listener.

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
```

`port` is the loopback TCP port; `0` (the default) requests an OS-assigned ephemeral port and `ctx.mcpHost.port` reads the bound value afterwards. The listener always binds `127.0.0.1`; there is no address field. `idleTimeoutMs` is the grant lifetime after the most recent authenticated request, defaulting to 30 minutes and validated between one second and 24 hours.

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
| [`src/convert.ts`](src/convert.ts) | Tool-result to `CallToolResult` projection, including durable images |
| [`src/token.ts`](src/token.ts) | Token minting, hashing, and `Authorization` parsing |
| [`src/types.ts`](src/types.ts) | `McpHostGrant`, `McpHostOpenOptions`, and internal access records |

### Serving tools

`tools/list` resolves the live agent with `ctx.agents.get(sessionId)`, takes `ctx.tools.schemas(agent)`, filters by `allow`, and validates each definition with the MCP tool schema. A session with no live agent answers with an MCP error that names the condition.

`tools/call` re-checks the allowlist and the session's visible definitions before running `ctx.tools.execute({ callId, name, arguments, agent, signal })`, forwarding the MCP request's abort signal and the call id. A disallowed, missing, or unknown tool answers with an MCP `method not found` error. The settled result is projected into an MCP `CallToolResult`: text blocks stay text, durable image references are read through `ctx.attachments` and sent as base64 image blocks, every other block becomes an explanatory text block, and a failed execution sets `isError`.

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

None, as it serves the session's existing tools to an external MCP client and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Loopback only.** The listener binds `127.0.0.1`; a harness on another machine cannot reach it without an external tunnel, which this package does not provide.
- **Tools only, no resources or prompts.** `tools/list` and `tools/call` are the complete surface; MCP resources, prompts, and subscriptions are not served.
- **One URL per host.** Every grant shares the endpoint and is distinguished by its bearer token, so an MCP client configuration that cannot attach an `Authorization` header cannot use the endpoint.
- **Revocation does not cancel in-flight work.** A request that authenticated before `revoke()` finishes under the access it captured.
- **Approval requires an open DSH turn.** A tool whose pipeline asks for approval blocks on `ctx.approval.request`, which needs an open turn in the bound session; an operator that only exposes MCP while no turn is open must keep the turn open itself.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

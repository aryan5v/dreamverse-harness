# Agent Note: The MCP host defers tools behind find_tools and call_tool

Status: implemented

English | [中文](2026-12-03-deferred-mcp-tool-exposure.zh.md)

## Problem

External harnesses (Claude Code, Codex, OpenCode) run DreamVerse conversations as operators and reach the DreamVerse tools through one loopback MCP grant from [`dsh-mcp-host`](../../../../packages/mcp/mcp-host/README.md). The grant listed every allowed tool, so `tools/list` carried 70 tool definitions, 74,539 characters or about 18,600 tokens, on every harness request before the harness's own system prompt and the conversation. Most of those tools serve one workflow step (timeline editing, reference nouns, harness operations), yet every turn paid for all of them, which shrinks the usable context and degrades tool selection.

## Decision

[`McpHostOpenOptions.direct`](../../../../packages/mcp/mcp-host/src/types.ts) is an optional predicate. When a grant has one, `tools/list` carries the allowed tools it accepts plus two gateway tools, and every other allowed tool is deferred. `find_tools` searches deferred tools by name and description words (at most `findToolsLimit` matches, a validated host config field) and describes named tools with their full description and input schema; its description carries a names-only catalog of the deferred tools grouped by underscore prefix. `call_tool` runs the named tool through the same allow check, `ctx.tools.execute` pipeline, approval, and result conversion as a direct call. Deferral changes listing only; `allow` alone decides what a grant may call. Without `direct`, the listing is unchanged.

[`dsh-operator-external`](../../../../packages/external/operator-external/README.md) owns the choice through two validated config fields: `toolExposure` (`deferred` by default, or `all`) and `directTools` (empty by default). A `directTools` entry outside the grant filter fails the plugin load. The DreamVerse bundle row sets the 16 tools of the directing skill and one shot's render loop, which brings the listing to 19,121 characters, about 4,800 tokens.

A deferred call reaches the operator as the gateway name, so the logged `tool/call` would name `call_tool` and the DreamVerse tool cards, keyed by tool name, would not render. Each provider therefore sets `mcpTool` on a `tool-call` event that targets the grant's server (Claude Code `mcp__<server>__<tool>`, the Codex item's `server` and `tool`, OpenCode `<server>_<tool>`), and the operator records the deployment tool: the bare `mcpTool`, or for `call_tool` the tool it names with that tool's own arguments. The harness's own tool name stays in the result's `meta.harnessTool`, so the log still records what the harness model called.

## Alternatives considered

**Rely on each harness's native tool search.** Claude Code 2.1.263 can defer MCP tools behind its built-in tool search (`ENABLE_TOOL_SEARCH`), but only for first-party Anthropic hosts, and under its default `auto` mode only above 10% of the context window, which this listing stays just below. The Codex and OpenCode providers expose no such setting. A host-level gateway works the same for every MCP client and keeps the core set under deployment control.

**Shorten the tool descriptions.** The largest definitions carry model-selection, prompt, and parameter guidance that the tools need when they are used. Trimming them would cost quality on every call to save context on turns that never call them.

**A narrower `allow` filter per conversation.** Removing tools makes them unreachable; the agent could not finish a workflow that needs a timeline or a reference tool. Deferral keeps every tool reachable for one extra round trip.

**Expose deferred tools as MCP resources.** Harness support for resources is uneven, and reading a resource does not run a tool, so a second mechanism would still be needed to call it.

**Record the gateway call verbatim.** Logging `call_tool` with its wrapper input keeps the harness's exact call but breaks every DreamVerse card and splits one tool's history across two names. Recording the deployment tool and keeping the harness name in `meta.harnessTool` keeps both facts.

## Consequences

The harness pays about 4,800 instead of 18,600 tokens of tool definitions per request with the bundle's set. A deferred tool costs one `find_tools` round trip before its first call in a conversation; its schema then stays in context. The direct set is a deployment choice that has to follow the skills: a tool the directing skill starts using belongs in `directTools`. A session tool named `find_tools` or `call_tool` makes listing fail for a grant with deferred tools. The provider-side `mcpTool` mapping depends on each harness's MCP tool naming; a harness that renames tools differently records its own name until its provider maps it. [`packages/bundle/dv/tests/mcp-exposure.spec.ts`](../../../../packages/bundle/dv/tests/mcp-exposure.spec.ts) pins the configured set against the real composition, the gateway definitions, and the size bound.

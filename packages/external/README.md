---
description: "The external package group: the external-harness provider seam, the conversation operator that drives a Session on a harness, and the Claude Code and OpenCode providers."
kind: "package-group"
---

# external/ — external-harness operator family

English | [中文](README.zh.md)

## Summary

The external package family lets a conversation run its turns on an outside coding harness instead of the DSH loop. `dsh-external-harness` defines the provider registry and the normalized event union; `dsh-operator-external` registers one conversation operator per provider and records the harness's activity as ordinary Session events; `dsh-external-harness-claude` drives the user's Claude Code CLI through the official Agent SDK; `dsh-external-harness-opencode` drives an owned `opencode serve` process group over the OpenCode HTTP API. The DreamVerse UI, Remote, persistence, and renderers stay unchanged because the operator writes the same turn, message, tool, approval, and streaming records the loop writes.
The external package family lets a conversation run its turns on an outside coding harness instead of the DSH loop. `dsh-external-harness` defines the provider registry and the normalized event union; `dsh-operator-external` registers one conversation operator per provider and records the harness's activity as ordinary Session events; `dsh-external-harness-claude` drives the user's Claude Code CLI through the official Agent SDK, and `dsh-external-harness-codex` drives the user's installed Codex app-server over its JSON-RPC protocol. The DreamVerse UI, Remote, persistence, and renderers stay unchanged because the operator writes the same turn, message, tool, approval, and streaming records the loop writes.

## Table of Contents

- [Packages](#packages)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`external-harness/`](external-harness/README.md) | Defines the external-harness service, the provider contract, and the normalized event union | `ctx.externalHarness` |
| [`operator-external/`](operator-external/README.md) | Registers one conversation operator per provider and drives its turns | registers on `ctx.agents` |
| [`external-harness-claude/`](external-harness-claude/README.md) | Provides the `claude-code` provider over the official Agent SDK | registers on `ctx.externalHarness` |
| [`external-harness-opencode/`](external-harness-opencode/README.md) | Provides the `opencode` provider over an owned `opencode serve` process group | registers on `ctx.externalHarness` |
| [`external-harness-codex/`](external-harness-codex/README.md) | Provides the `codex` provider over the installed `codex app-server` JSON-RPC protocol | registers on `ctx.externalHarness` |

<a id="dev-note"></a>
## Dev Note

None.

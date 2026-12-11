# Agent Note: External harnesses run the local CLI on its own login in auto mode

Status: implemented

English | [中文](2026-12-10-local-cli-harnesses-in-auto-mode.zh.md)

## Problem

DreamVerse is the interface; Claude Code, Codex and OpenCode do the work when a conversation runs on one of them. The providers had drifted from how a user runs these tools locally. Claude Code fell back to the Agent SDK's bundled CLI and was signed in through a `claude setup-token` card, Codex ran a copy bundled with the package, and OpenCode was handed an `OPENCODE_API_KEY` from an in-app card. The operator defaulted to `supervised`, so every command waited on a DreamVerse approval, and the harness had no way to know that it could repair the model servers or DreamVerse itself. The Models page showed three subscription cards whose state said nothing about whether a conversation could actually start.

## Decision

Each provider runs the CLI the user installed and signed in to. [`LocalCli`](../../../../packages/external/external-harness/src/cli.ts) in the Service Definition locates the executable (configured path, else `PATH`, then configured well-known directories), reads the version and sign-in through bounded read-only probes (`claude auth status --json`, `codex login status`, `opencode auth list`), caches the result until an explicit refresh, and runs the CLI's own update command. Providers publish it as the optional `ExternalHarnessProvider.cli`. Claude Code runs on its own login unless a credential reference is configured and resolves; OpenCode likewise; Codex launches `codex app-server` from the detected binary instead of the bundled package. A missing or signed-out CLI fails the turn with one sentence that names the command to run.

The operator's default permission level is the new `auto`: Claude Code's `auto` classifier mode, Codex's automatic reviewer (`approvalsReviewer: auto_review`, the app-server form of `--approve-for-me`) in a configurable sandbox defaulting to `danger-full-access`, and OpenCode's allow-all ruleset, since OpenCode has no reviewer. `supervised`, `auto-edit` and `full` stay selectable through the validated `permissionMode` field; `full` (`bypassPermissions`, `never`) is never the default. The first turn of a conversation opens with a logged `user/message` (source `operator-external`, form `instructions`) naming the harness root and `DSH_HOME`, so the harness may inspect and fix them.

[`dsh-operator-external`](../../../../packages/external/operator-external/README.md#cli-routes) serves the CLI status and the fixed update command over two authenticated routes. The Models page replaces the Claude and OpenCode Go subscription cards with a **Coding agents** list in the style of T3 Code's provider settings: version, Signed in · plan / Signed out / Not installed, Check again, Update with its output in place, and Sign in that shows the CLI's login command to copy. The **Run conversations with** menu disables an operator whose CLI cannot run. The ChatGPT sign-in card stays, because it is the only way to give the director LLM's `openai-codex` route a ChatGPT login; Claude tokens and OpenCode Go keys still reach the director through the `anthropic` and `opencode-go` provider rows.

## Alternatives considered

**Keep the in-app sign-in cards for the harnesses.** A pasted token or key duplicates a login the CLI already holds, drifts from it, and can sign the harness into a different account than the user's terminal. Using the CLI's own login means one account and one place to fix it.

**Run the sign-in commands from the browser.** T3 Code runs `claude auth login` with a captured `BROWSER` and Codex's `account/login/start`. That needs interactive process plumbing for each CLI and could not be exercised here without touching the user's real logins; showing the fixed command with a copy action covers the same need with no new process surface.

**Default to `full`.** Bypass modes remove every check, including the CLI's own classifier or reviewer. `auto` gives the harness the same machine access while keeping the CLI's own safety review.

**Workspace-only sandbox for Codex `auto`.** T3 Code pairs Codex's reviewer with `workspace-write`. The goal here is a harness that can fix model servers and DreamVerse outside the project, so the default is `danger-full-access`, with `autoSandbox: workspace-write` available.

**Put the CLI status in a new package.** The status belongs to each provider and the routes to the operator plugin that already owns the provider registry consumer; a new package would add a seam with one consumer.

## Consequences

A conversation runs the same tool, version and account the user runs in a terminal, and the Models page shows whether it can start. The harness runs with machine-wide access by default; only the CLI's own classifier or reviewer stands between it and the machine, and with Codex under `danger-full-access` the reviewer sees only the requests Codex still raises. Codex now depends on a locally installed `codex` that speaks the app-server protocol this provider was written against. The first-turn note adds about 50 tokens once per conversation and introduces the `operator-external` message source. Sign-in still happens in a terminal.

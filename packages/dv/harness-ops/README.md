# @dv/harness-ops

English | [中文](README.zh.md)

Harness operations for DreamVerse. This host plugin registers five tools on `ctx.tools`, so whichever agent runs a conversation — the DeepSeek Harness loop or an external harness through MCP — can diagnose and repair the harness itself: read health and failure history, change the default operator model, and read or change one plugin's settings under approval. It also registers the `harness-operations` skill.

## Configuration

| Field | Default | Use |
| --- | --- | --- |
| `allowedPlugins` | `['llm-pi-ai', 'dv-reactor', 'dv-openrouter', 'dv-fastvideo', 'dv-models']` | Profile entry ids that `dv_ops_config_get` and `dv_ops_config_set` may address |
| `hostLogPath` | Empty | Host log file whose tail `dv_ops_recent_errors` reports; empty reads no log |

Any other plugin id is refused before a settings read or write, and an empty allow-list refuses every plugin. The Host exposes no in-memory log ring buffer, so `hostLogPath` is the only source of host log lines; an unreadable file reports no lines.

## Diagnosis

`dv_ops_status` joins the configurable-provider directory with the live adapter routes from `ctx.llm`, reads each route's `apiKeyEnv` from `ctx.settings`, and asks `ctx.credentials` whether that reference is stored. A route is usable when an adapter serves it and the credential its profile names is stored; a profile that names no reference authenticates through the provider's own path and owes no key. The report also carries the default operator model from `ctx.agentDefaultModel`, the generation providers registered in `ctx.dvModels`, the workers from `ctx.dvHardware` when it is mounted, and process facts including the free disk of the projects folder. `dv_ops_recent_errors` reads a bounded in-memory ring buffer of failed turns and failed tool calls observed on `session/event`, plus the configured host log tail. Neither read returns a credential value: settings reads always request redacted secrets.

## Repair under approval

`dv_ops_switch_model` validates that an adapter serves the requested route and that the credential its profile names is stored, then saves the default selection through `ctx.agentDefaultModel`. `dv_ops_config_set` applies path-addressed edits through the same settings service that backs `remote.settings.mutate`, restricted to the allow-list. Both register a `tools/pre-execute` gate that returns `ask`, so the tool registry asks the user through `ctx.approval`; a deployment without an approval channel denies the call, and a denial is final.

## Runtime invariants

No standalone invariant is published: this plugin owns no cross-service relation that an independent observation could diverge on. Behavior tests cover the route join, both reports, the allow-list, and the approval gate.

## Model Experience

### `dv_ops_status` tool definition and results

#### What the model sees

While the DSH tool registry is mounted, the agent sees `dv_ops_status` with no arguments. A successful call returns one text block with JSON: `generatedAt`, `defaultModel`, `llmRoutes`, `generationProviders`, `hardware`, and `process`. An absent service reports `null` or an empty list instead of failing, so the tool is safe to call in any composition.

##### dv_ops_status description

```markdown
Report the harness health in one JSON object: every configured LLM route and whether it can serve a request, the default operator model, the registered generation providers, the hardware workers when they are configured, and process facts including the free disk of the projects folder. Read-only: it changes nothing. Call it before diagnosing a failure and before dv_ops_switch_model.
```

##### dv_ops_status argument descriptions

- No arguments.

#### Token effect

About 100 tokens for the definition in every request while the tool registry is mounted. One result costs tokens in proportion to the number of routes and providers.

#### KV Cache effect

The definition is fixed text in the stable tool section. Mounting or removing this package changes the tool list and invalidates the cached prefix from the tool section on. A result is appended after its call and does not change the cached prefix before it.

### `dv_ops_recent_errors` tool definition and results

#### What the model sees

A call returns one text block with JSON: `session`, `total`, `errors`, and `hostLog`. `errors` lists the newest failures first, each with `seq`, `time`, `kind`, `turn`, an optional `step` and `name`, `code`, and `message`. The report is bounded by the `limit` argument and by the ring buffer, and `hostLog` is `null` unless `hostLogPath` is configured and readable.

##### dv_ops_recent_errors description

```markdown
Report the most recent failed turns and failed tool calls of this conversation, and the tail of the host log when one is configured. Read-only and bounded. Call it with dv_ops_status to diagnose a failed render, a rejected provider, or an unexpected error, then explain the failures and fix the cause with an approved tool.
```

##### dv_ops_recent_errors argument descriptions

- `session_id`: The conversation to report; default: this conversation.
- `limit`: The most failures to return, 1 to 100. Default 20.

#### Token effect

About 95 tokens for the definition in every request while the tool registry is mounted. One result costs tokens in proportion to the returned failures and host log lines.

#### KV Cache effect

The definition is fixed text in the stable tool section. A result is appended after its call and does not change the cached prefix before it.

### `dv_ops_switch_model` tool definition and results

#### What the model sees

A call returns one text block with JSON: `provider`, `model`, `reasoningEffort`, `previous`, and `route`. The tool refuses a route that no adapter serves or whose named credential is not stored, refuses a composition without `ctx.agentDefaultModel`, and is denied unless the user approves.

##### dv_ops_switch_model description

```markdown
Change the default operator model for new conversations to a configured, usable LLM route. Validates that an adapter serves the route and that the credential its profile names is stored. Requires user approval. Read dv_ops_status first; a switch does not change the model of a conversation already running.
```

##### dv_ops_switch_model argument descriptions

- `provider`: The provider from dv_ops_status, such as deepseek-official.
- `model`: The model on that provider to make the operator default.
- `reasoning_effort`: The adapter reasoning effort, when the model declares efforts.

#### Token effect

About 95 tokens for the definition in every request while the tool registry is mounted. One result is small.

#### KV Cache effect

The definition is fixed text in the stable tool section. A result is appended after its call. The saved selection changes the model of the next conversation, not the cached prefix of this one.

### `dv_ops_config_get` tool definition and results

#### What the model sees

A call returns one text block with the redacted settings view of the named plugin: `plugin`, `revision`, `value`, `schema`, `autoGenerate`, and `secrets`. `secrets` lists each declared secret field's path and whether it is stored; the value itself is never returned. The tool refuses a plugin outside the allow-list and a plugin that is not configurable.

##### dv_ops_config_get description

```markdown
Read one plugin's settings as a redacted JSON view: credential values are never returned. The plugin must be in the harness-ops allow-list. Read-only. Use it to explain a deployment's configuration before changing it with dv_ops_config_set.
```

##### dv_ops_config_get argument descriptions

- `plugin`: The profile entry id, or plugin id, to read, such as llm-pi-ai.

#### Token effect

About 90 tokens for the definition in every request while the tool registry is mounted. One result costs tokens in proportion to the plugin's schema and value.

#### KV Cache effect

The definition is fixed text in the stable tool section. A result is appended after its call and does not change the cached prefix before it.

### `dv_ops_config_set` tool definition and results

#### What the model sees

A call returns one text block with the redacted settings view after the write plus `applied: true`. The tool refuses a plugin outside the allow-list, a plugin that is not configurable, and a revision conflict, and it is denied unless the user approves.

##### dv_ops_config_set description

```markdown
Change one plugin's settings with path-addressed edits, without restating redacted secrets. The plugin must be in the harness-ops allow-list. Requires user approval. Read dv_ops_config_get first for the current value and revision, then set or unset exactly the paths you mean; the answer is the redacted settings after the write.
```

##### dv_ops_config_set argument descriptions

- `plugin`: The profile entry id, or plugin id, to change.
- `ops`: The edits to apply, in order.
- `expected_revision`: The revision from dv_ops_config_get; omit to write unconditionally.

#### Token effect

About 130 tokens for the definition in every request while the tool registry is mounted. One result costs tokens in proportion to the plugin's schema and value.

#### KV Cache effect

The definition is fixed text in the stable tool section. A result is appended after its call. The write changes the plugin's live configuration and may invalidate prompts or tool text owned by that plugin.

### `harness-operations` skill

#### What the model sees

While the DSH skill registry is mounted, the agent may load the runtime skill `harness-operations`. It is model-invocable and not user-invocable, and it is not a prompt section: the agent reads it through the skill loader.

##### Skill catalog line

```markdown
harness-operations: How to diagnose and repair the running DreamVerse harness: read health and failure history first, explain the result, then change the operator model or a plugin setting under approval.
```

#### Token effect

The catalog line costs about 30 tokens in every request while the skill registry is mounted. Loading the skill adds its body, about 500 tokens, to the request that loads it.

#### KV Cache effect

The catalog line is fixed text. Loading the skill appends its body to the conversation and changes the cached prefix from the point of the load.

## Known Limitations and Deferred Work

- **No host log ring buffer**: the Host keeps no in-memory log, so `dv_ops_recent_errors` reports host log lines only from the file named by `hostLogPath`.
- **Recent history starts at plugin load**: the error ring buffer observes `session/event` while the plugin is mounted, so failures from before a reload are not reported.
- **The switch does not touch a running conversation**: `dv_ops_switch_model` changes the default selection for new conversations only.
- **No service restart or code repair**: the tools read and change configuration; they do not restart services or patch source.

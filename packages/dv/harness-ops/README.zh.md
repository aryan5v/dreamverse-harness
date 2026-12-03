# @dv/harness-ops

[English](README.md) | 中文

DreamVerse 的 Harness 运维。该 Host 插件在 `ctx.tools` 上注册五个工具，因此无论由哪个 agent 运行对话——DeepSeek Harness 循环或通过 MCP 接入的外部 harness——都能诊断并修复 harness 自身：读取健康状态与失败历史、更换默认 operator 模型，并在批准后读取或修改某个插件的设置。它还会注册 `harness-operations` skill。

## 配置

| 字段 | 默认值 | 用途 |
| --- | --- | --- |
| `allowedPlugins` | `['llm-pi-ai', 'dv-reactor', 'dv-openrouter', 'dv-fastvideo', 'dv-models']` | `dv_ops_config_get` 与 `dv_ops_config_set` 可寻址的 profile 条目 id |
| `hostLogPath` | 空 | `dv_ops_recent_errors` 报告的 Host 日志文件尾部；为空则不读取日志 |

其他任何插件 id 都会在读取或写入设置之前被拒绝，空 allow-list 会拒绝每个插件。Host 不提供内存中的日志环形缓冲，因此 `hostLogPath` 是 Host 日志行的唯一来源；不可读的文件报告为空。

## 诊断

`dv_ops_status` 将可配置 provider 目录与 `ctx.llm` 中的实时 adapter 路由合并，从 `ctx.settings` 读取每条路由的 `apiKeyEnv`，并询问 `ctx.credentials` 该引用是否已存储。当 adapter 提供该路由、且其 profile 指名的凭据已存储时，该路由可用；profile 未指名引用时通过 provider 自身的路径认证，不需要 key。报告还包含来自 `ctx.agentDefaultModel` 的默认 operator 模型、注册到 `ctx.dvModels` 的生成 provider、挂载时来自 `ctx.dvHardware` 的 worker，以及包括 projects 文件夹可用磁盘在内的进程事实。`dv_ops_recent_errors` 读取在 `session/event` 上观察到的失败轮次与失败工具调用的有界内存环形缓冲，外加配置的 Host 日志尾部。两种读取都不会返回凭据值：设置读取始终请求脱敏后的 secret。

## 在批准下修复

`dv_ops_switch_model` 验证 adapter 提供所请求的路由、且其 profile 指名的凭据已存储，然后通过 `ctx.agentDefaultModel` 保存默认选择。`dv_ops_config_set` 通过与 `remote.settings.mutate` 同一套设置服务应用按路径寻址的编辑，并限制在 allow-list 内。两者都注册一个返回 `ask` 的 `tools/pre-execute` 门禁，因此工具注册表会通过 `ctx.approval` 询问用户；没有批准通道的部署会拒绝该调用，且拒绝是最终结果。

## 运行时不变式

不发布独立的 invariant：该插件不拥有任何可能产生分歧的跨服务关系，独立观察无从对比。行为测试覆盖路由合并、两份报告、allow-list 与批准门禁。

## 模型体验

### `dv_ops_status` 工具定义与结果

#### 模型看到的内容

挂载 DSH 工具注册表时，agent 看到无参数的 `dv_ops_status`。成功调用返回一个文本块，其中是 JSON：`generatedAt`、`defaultModel`、`llmRoutes`、`generationProviders`、`hardware` 与 `process`。缺失的服务报告 `null` 或空列表而不失败，因此在任何组合中调用该工具都是安全的。

##### dv_ops_status 描述

```markdown
Report the harness health in one JSON object: every configured LLM route and whether it can serve a request, the default operator model, the registered generation providers, the hardware workers when they are configured, and process facts including the free disk of the projects folder. Read-only: it changes nothing. Call it before diagnosing a failure and before dv_ops_switch_model.
```

##### dv_ops_status 参数说明

- 无参数。

#### Token 影响

挂载工具注册表时，定义在每个请求中约占 100 token。一次结果的 token 开销与路由和 provider 的数量成正比。

#### KV Cache 影响

定义是稳定工具段中的固定文本。挂载或移除本包会改变工具列表，并使工具段起的缓存前缀失效。结果在其调用之后追加，不改变其之前的缓存前缀。

### `dv_ops_recent_errors` 工具定义与结果

#### 模型看到的内容

一次调用返回一个文本块，其中是 JSON：`session`、`total`、`errors` 与 `hostLog`。`errors` 以最新失败在前列出，每项含 `seq`、`time`、`kind`、`turn`、可选的 `step` 与 `name`、`code` 及 `message`。报告受 `limit` 参数与环形缓冲限制；除非配置了可读的 `hostLogPath`，`hostLog` 为 `null`。

##### dv_ops_recent_errors 描述

```markdown
Report the most recent failed turns and failed tool calls of this conversation, and the tail of the host log when one is configured. Read-only and bounded. Call it with dv_ops_status to diagnose a failed render, a rejected provider, or an unexpected error, then explain the failures and fix the cause with an approved tool.
```

##### dv_ops_recent_errors 参数说明

- `session_id`：要报告的对话；默认：本对话。
- `limit`：最多返回的失败数，1 到 100。默认 20。

#### Token 影响

挂载工具注册表时，定义在每个请求中约占 95 token。一次结果的 token 开销与返回的失败数和 Host 日志行数成正比。

#### KV Cache 影响

定义是稳定工具段中的固定文本。结果在其调用之后追加，不改变其之前的缓存前缀。

### `dv_ops_switch_model` 工具定义与结果

#### 模型看到的内容

一次调用返回一个文本块，其中是 JSON：`provider`、`model`、`reasoningEffort`、`previous` 与 `route`。没有 adapter 提供的路由、或指名凭据未存储的路由会被拒绝；缺少 `ctx.agentDefaultModel` 的组合会被拒绝；除非用户批准，调用会被拒绝。

##### dv_ops_switch_model 描述

```markdown
Change the default operator model for new conversations to a configured, usable LLM route. Validates that an adapter serves the route and that the credential its profile names is stored. Requires user approval. Read dv_ops_status first; a switch does not change the model of a conversation already running.
```

##### dv_ops_switch_model 参数说明

- `provider`：来自 dv_ops_status 的 provider，例如 deepseek-official。
- `model`：该 provider 上要设为 operator 默认值的模型。
- `reasoning_effort`：adapter 的推理强度，当该模型声明了强度时使用。

#### Token 影响

挂载工具注册表时，定义在每个请求中约占 95 token。一次结果很小。

#### KV Cache 影响

定义是稳定工具段中的固定文本。结果在其调用之后追加。保存的选择改变下一个对话的模型，而不是本对话的缓存前缀。

### `dv_ops_config_get` 工具定义与结果

#### 模型看到的内容

一次调用返回一个文本块，其中是指名插件的脱敏设置视图：`plugin`、`revision`、`value`、`schema`、`autoGenerate` 与 `secrets`。`secrets` 列出每个已声明 secret 字段的路径及其是否已存储；值本身绝不会返回。allow-list 之外的插件与不可配置的插件都会被拒绝。

##### dv_ops_config_get 描述

```markdown
Read one plugin's settings as a redacted JSON view: credential values are never returned. The plugin must be in the harness-ops allow-list. Read-only. Use it to explain a deployment's configuration before changing it with dv_ops_config_set.
```

##### dv_ops_config_get 参数说明

- `plugin`：要读取的 profile 条目 id 或插件 id，例如 llm-pi-ai。

#### Token 影响

挂载工具注册表时，定义在每个请求中约占 90 token。一次结果的 token 开销与插件的 schema 和值成正比。

#### KV Cache 影响

定义是稳定工具段中的固定文本。结果在其调用之后追加，不改变其之前的缓存前缀。

### `dv_ops_config_set` 工具定义与结果

#### 模型看到的内容

一次调用返回写入后的脱敏设置视图，外加 `applied: true`。allow-list 之外的插件、不可配置的插件与 revision 冲突都会被拒绝；除非用户批准，调用会被拒绝。

##### dv_ops_config_set 描述

```markdown
Change one plugin's settings with path-addressed edits, without restating redacted secrets. The plugin must be in the harness-ops allow-list. Requires user approval. Read dv_ops_config_get first for the current value and revision, then set or unset exactly the paths you mean; the answer is the redacted settings after the write.
```

##### dv_ops_config_set 参数说明

- `plugin`：要修改的 profile 条目 id 或插件 id。
- `ops`：按顺序应用的编辑。
- `expected_revision`：来自 dv_ops_config_get 的 revision；省略则不检查版本直接写入。

#### Token 影响

挂载工具注册表时，定义在每个请求中约占 130 token。一次结果的 token 开销与插件的 schema 和值成正比。

#### KV Cache 影响

定义是稳定工具段中的固定文本。结果在其调用之后追加。写入会改变插件的实时配置，并可能使该插件拥有的提示词或工具文本失效。

### `harness-operations` skill

#### 模型看到的内容

挂载 DSH skill 注册表时，agent 可以加载运行时 skill `harness-operations`。它可由模型调用、不可由用户调用，也不是提示词段落：agent 通过 skill 加载器读取它。

##### Skill 目录行

```markdown
harness-operations: How to diagnose and repair the running DreamVerse harness: read health and failure history first, explain the result, then change the operator model or a plugin setting under approval.
```

#### Token 影响

挂载 skill 注册表时，目录行在每个请求中约占 30 token。加载该 skill 会将其正文（约 500 token）加入加载它的请求。

#### KV Cache 影响

目录行是固定文本。加载该 skill 会把其正文追加到对话中，并从加载点起改变缓存前缀。

## 已知限制与后续工作

- **没有 Host 日志环形缓冲**：Host 不保存内存日志，因此 `dv_ops_recent_errors` 仅从 `hostLogPath` 指名的文件报告 Host 日志行。
- **近期历史从插件加载开始**：错误环形缓冲在插件挂载期间观察 `session/event`，因此重载之前的失败不会被报告。
- **切换不影响正在运行的对话**：`dv_ops_switch_model` 只改变新对话的默认选择。
- **不重启服务、不修复代码**：这些工具读取和修改配置；它们不重启服务，也不修补源码。

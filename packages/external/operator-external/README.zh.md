---
description: "基于 ctx.externalHarness 的会话 operator：在已注册 harness 上驱动 Session 轮次，并把其事件记录为普通 Session 记录。"
kind: "package-service"
---

# @deepseek-ai/dsh-operator-external

[English](README.md) | 中文

## 概述

为每个 `ctx.externalHarness` provider 注册一个会话 operator。持久 `agentPreset` 为 `operator:<provider>` 的 Session 在每一轮由该 harness 运行：operator 打开 `turn/start`、`user/message`、`step/start`，以 Session 的 cwd、MCP 授权和已存原生 id 启动一次 provider run，把归一化事件映射为 `agent/assistant-stream`、`assistant/message`、`tool/call`、`tool/result`，通过 `ctx.approval` 桥接审批，并以明确原因关闭 `step/end` 与 `turn/end`。聊天中可见的每一项事实都是 Session 事件。run 默认使用 harness 自己的自动模式（`auto`）；MCP 授权延后 `directTools` 之外的每个工具，因此 harness 每次请求只为这些定义付出代价。

## 目录

- [使用本包](#use-this-package)
- [轮次映射](#turn-mapping)
- [审批](#approvals)
- [MCP 授权](#mcp-grant)
- [编程智能体 CLI 路由](#cli-routes)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 external-harness service 与所需 provider 之后挂载本插件：

```ts
import OperatorExternal from '@deepseek-ai/dsh-operator-external'

await ctx.plugin(OperatorExternal, {
  permissionMode: 'auto',
  toolExposure: 'deferred',
  directTools: ['skill', 'dv_proj_state', 'dv_shot_render'],
})
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `permissionMode` | `auto` | 传给每次 provider run 的权限级别（`supervised`、`auto-edit`、`auto`、`full`）；见[审批](#approvals) |
| `toolExposure` | `deferred` | `all` 列出授权允许的每个工具；`deferred` 列出 `directTools` 以及 MCP host 的 `find_tools` 和 `call_tool` |
| `directTools` | `[]` | 在 `deferred` 下带完整定义列出的工具名；在 `all` 下忽略 |
| `harnessRoot` | 检测 | 第一轮说明中作为 harness 安装位置的目录；未设置时取本包路径中第一个 `node_modules` 之上的目录，否则取最近的含 `pnpm-workspace.yaml` 的祖先目录 |

授权过滤条件（`dv_*` 或 `skill`）之外的 `directTools` 条目会使插件加载失败，错误中指明该名称。会话未注册的名称不会被列出。

插件不会为已知 provider 重复注册 operator；通过 `external-harness/provider-added` 覆盖之后挂载的 provider；插件 fiber 卸载时移除全部 operator。用 Session 的 `agentPreset` 中的 `agentPresetForOperator(providerName)` 把会话路由到它，并以同一持久值恢复。

<a id="turn-mapping"></a>
## 轮次映射

| provider 事件 | 持久或实时记录 |
|---|---|
| `turn-started` | 实时 turn-started 信号；原生 id 变化时追加可忽略的 `external-harness/native-session` 事件 |
| `text-delta` / `reasoning-delta` | `agent/assistant-stream` 的 start/chunk 帧，随后是组装好的 `assistant/message` |
| `message` | 同一 assistant 流，作为整块文本 |
| `tool-call` | `tool/call`，带 harness 名称与原始参数；到达 MCP 授权的调用记录部署工具，见 [MCP 授权](#mcp-grant) |
| `tool-result` | `tool/result`，带 `meta.externalHarness`；记录名称不同时以 `meta.harnessTool` 保留 harness 名称；失败时带错误标识 |
| `turn-completed` | 结算 `assistant/message` 上的 usage |
| `error` | `agent/error` 与带 `error` 原因的 `turn/end` |

取消会中止轮次信号、等待 harness 的 `turn-started` 信号、调用 `interrupt()`、以 `EXTERNAL_HARNESS_UNSETTLED` 结果结算每个未闭合工具调用，并以调用方的中止原因关闭 `turn/end`。流中已产生可见文本的轮次会结算为 `interrupted` 的 `assistant/message`；没有可见文本的轮次结算为 `assistant/attempt`。

<a id="approvals"></a>
## 审批

`auto`（默认）选择各 harness 自己可访问整台机器的自动模式：Claude Code 的 `auto` 分类器模式、Codex 的自动审查、OpenCode 的全部允许规则集；没有请求会到达对话。`full` 跳过原生检查，从不作为默认值。

在 `supervised` 模式下，operator 的 `approve` 桥调用 `ctx.approval.request({ agent, toolName, reason, signal })`。`allowed-once` 映射为 `allow`，其余结果映射为 `deny`。未挂载审批 service 时，桥不询问即拒绝。因此审批审计对始终被 operator 打开的轮次包住。

<a id="mcp-grant"></a>
## MCP 授权

当部署挂载 `mcpHost` service 时，operator 为每个会话铸造一个允许 `dv_*` 工具和 `skill` 加载器的授权，在每次 start spec 上传递其 URL 与请求头，并在会话处置时撤销。没有该 service 时，start spec 携带 `mcp: null`，harness 仅使用原生工具运行。

在 `deferred` 暴露下，授权向 [`mcpHost.open`](../../mcp/mcp-host/README.zh.md#deferring-tools) 传入 `direct: name => directTools.includes(name)`：harness 列出直接工具，加上描述中列出每个延后工具名称的 `find_tools`，以及以与直接调用相同的流水线和审批运行延后工具的 `call_tool`。DreamVerse bundle 列出 16 个直接工具；对其 70 个暴露工具，`tools/list` 载荷从 74,539 个字符降到 19,121 个字符，即每次 harness 请求约从 18,600 token 降到 4,800 token。一个延后工具在会话中首次调用前需要一次 `find_tools` 往返。

provider 在指向授权服务器的 `tool-call` 事件上设置 `mcpTool`，因此记录的 `tool/call` 使用部署工具名而非 harness 带前缀的名称，DreamVerse 工具卡片也就与 DSH 模型调用使用同一名称作为键：

| Provider | harness 名称 | 记录名称 |
|---|---|---|
| Claude Code | `mcp__<server>__dv_shot_render` | `dv_shot_render` |
| Codex | `mcp__<server>__dv_shot_render`，来自条目的 `server` 和 `tool` | `dv_shot_render` |
| OpenCode | `<server>_dv_shot_render`，服务器名中 `[A-Za-z0-9_-]` 之外的字符替换为 `_` | `dv_shot_render` |

对于 `call_tool`，记录的 `tool/call` 使用调用中 `name` 所指的工具，并记录其 `arguments`（缺省时为空对象）。没有字符串 `name` 的 `call_tool` 输入以及 `find_tools` 调用以网关名称记录。harness 自己的名称保留在结果的 `meta.harnessTool` 中。

<a id="cli-routes"></a>
## 编程智能体 CLI 路由

主机挂载 `ctx.connection` 时，插件为声明了 `cli` 的 provider 注册两条经过认证的 Fetch 路由：

| 路由 | 行为 |
|---|---|
| `GET /api/external-harness/clis` | 依据每个 provider 的缓存状态返回 `{ data: [{ id, displayName, installed, path?, version?, signedIn, plan?, loginCommand, updateCommand }] }`；`?refresh=1` 重新探测 |
| `POST /api/external-harness/clis/update` | 请求体 `{ "id": "<provider>" }`；运行该 provider 的固定更新命令并返回 `{ data: { ok, output, agent } }`。同一 provider 的并发请求共享一次运行；其他请求体返回 400 |

没有路由接受命令文本。探测或更新失败时返回 500 和一句固定的话，并在主机上记录原因。

<a id="model-experience"></a>
## 模型体验

间接地，经由它追加的普通 Session 事件，由既有会话界面渲染。没有原生 thread 的会话第一轮以一条 `user/message` 开头，其来源为 `{ kind: 'operator-external', form: 'instructions' }`，文本为：`The app hosting this conversation runs from <root>, and its state and logs are in <DSH_HOME> (DSH_HOME). You may inspect and fix them, along with model servers and anything else on this machine, when the request needs it.` 这条说明在 prompt 与日志中都位于用户消息之前，每个会话只增加约 50 个 token，恢复原生 thread 时不再重复。harness 模型看到 MCP 授权的工具列举；`toolExposure` 与 `directTools` 决定该列举在每次 harness 请求中携带多少工具定义（[MCP 授权](#mcp-grant)）。

#### KV Cache effect

无直接影响；operator 不组装任何 DSH 模型请求。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **steer 只排队，不直通**——run 进行中的 `steer` 由下一轮领取；当前没有 provider 声明支持轮中 steer。
- **待处理 inbox 仅在内存中**——轮次运行期间排队的输入若在轮次领取前进程退出，则会丢失。
- **原生 id 事件可忽略**——`external-harness/native-session` 携带 `ignorable: true`，未声明该类型的运行时跳过它，而不是拒绝日志。
- **每个 operator id 一个 provider**——同一 harness 的两个 provider 实例需要不同名称。
- **授权过滤条件固定**——授权允许 `dv_*` 工具和 `skill`；`directTools` 在其中选择，不能扩大过滤范围。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

operator 以 `ctx.sessions.prepare`/`enter`/`announce` 组合 Session，以 `ctx.agents.enter`/`announce` 组合 Agent，镜像循环的事务而不依赖 `dsh-agent-loop`。assistant 流复用公开的 `AssistantStreamAccumulator` 与 `BlockAssembler`，因此 harness 轮次的重建方式与模型轮次完全一致。

</details>

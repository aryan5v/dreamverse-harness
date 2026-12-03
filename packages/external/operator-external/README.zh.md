---
description: "基于 ctx.externalHarness 的会话 operator：在已注册 harness 上驱动 Session 轮次，并把其事件记录为普通 Session 记录。"
kind: "package-service"
---

# @deepseek-ai/dsh-operator-external

[English](README.md) | 中文

## 概述

为每个 `ctx.externalHarness` provider 注册一个会话 operator。持久 `agentPreset` 为 `operator:<provider>` 的 Session 在每一轮由该 harness 运行：operator 打开 `turn/start`、`user/message`、`step/start`，以 Session 的 cwd、MCP 授权和已存原生 id 启动一次 provider run，把归一化事件映射为 `agent/assistant-stream`、`assistant/message`、`tool/call`、`tool/result`，通过 `ctx.approval` 桥接审批，并以明确原因关闭 `step/end` 与 `turn/end`。聊天中可见的每一项事实都是 Session 事件。

## 目录

- [使用本包](#use-this-package)
- [轮次映射](#turn-mapping)
- [审批](#approvals)
- [MCP 授权](#mcp-grant)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 external-harness service 与所需 provider 之后挂载本插件：

```ts
import OperatorExternal from '@deepseek-ai/dsh-operator-external'

await ctx.plugin(OperatorExternal, { permissionMode: 'supervised' })
```

插件不会为已知 provider 重复注册 operator；通过 `external-harness/provider-added` 覆盖之后挂载的 provider；插件 fiber 卸载时移除全部 operator。用 Session 的 `agentPreset` 中的 `agentPresetForOperator(providerName)` 把会话路由到它，并以同一持久值恢复。

<a id="turn-mapping"></a>
## 轮次映射

| provider 事件 | 持久或实时记录 |
|---|---|
| `turn-started` | 实时 turn-started 信号；原生 id 变化时追加可忽略的 `external-harness/native-session` 事件 |
| `text-delta` / `reasoning-delta` | `agent/assistant-stream` 的 start/chunk 帧，随后是组装好的 `assistant/message` |
| `message` | 同一 assistant 流，作为整块文本 |
| `tool-call` | `tool/call`，带 harness 名称与原始参数 |
| `tool-result` | `tool/result`，带 `meta.externalHarness`，失败时带错误标识 |
| `turn-completed` | 结算 `assistant/message` 上的 usage |
| `error` | `agent/error` 与带 `error` 原因的 `turn/end` |

取消会中止轮次信号、等待 harness 的 `turn-started` 信号、调用 `interrupt()`、以 `EXTERNAL_HARNESS_UNSETTLED` 结果结算每个未闭合工具调用，并以调用方的中止原因关闭 `turn/end`。流中已产生可见文本的轮次会结算为 `interrupted` 的 `assistant/message`；没有可见文本的轮次结算为 `assistant/attempt`。

<a id="approvals"></a>
## 审批

在 `supervised` 模式下，operator 的 `approve` 桥调用 `ctx.approval.request({ agent, toolName, reason, signal })`。`allowed-once` 映射为 `allow`，其余结果映射为 `deny`。未挂载审批 service 时，桥不询问即拒绝。因此审批审计对始终被 operator 打开的轮次包住。

<a id="mcp-grant"></a>
## MCP 授权

当部署挂载 `mcpHost` service 时，operator 为每个会话铸造一个授权，过滤条件为 `allow: name => name.startsWith('dv_')`，在每次 start spec 上传递其 URL 与请求头，并在会话处置时撤销。没有该 service 时，start spec 携带 `mcp: null`，harness 仅使用原生工具运行。

<a id="model-experience"></a>
## 模型体验

间接地，经由它追加的普通 Session 事件，由既有会话界面渲染。

#### KV Cache effect

无直接影响；operator 不组装任何 DSH 模型请求。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **steer 只排队，不直通**——run 进行中的 `steer` 由下一轮领取；当前没有 provider 声明支持轮中 steer。
- **待处理 inbox 仅在内存中**——轮次运行期间排队的输入若在轮次领取前进程退出，则会丢失。
- **原生 id 事件可忽略**——`external-harness/native-session` 携带 `ignorable: true`，未声明该类型的运行时跳过它，而不是拒绝日志。
- **每个 operator id 一个 provider**——同一 harness 的两个 provider 实例需要不同名称。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

operator 以 `ctx.sessions.prepare`/`enter`/`announce` 组合 Session，以 `ctx.agents.enter`/`announce` 组合 Agent，镜像循环的事务而不依赖 `dsh-agent-loop`。assistant 流复用公开的 `AssistantStreamAccumulator` 与 `BlockAssembler`，因此 harness 轮次的重建方式与模型轮次完全一致。

</details>

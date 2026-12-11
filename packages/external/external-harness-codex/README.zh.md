---
description: "基于官方 codex app-server JSON-RPC 协议的 codex external-harness provider，支持 MCP 注入、流式输出、原生权限模式与交互式审批。"
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness-codex

[English](README.md) | 中文

## 概述

在 `ctx.externalHarness` 上注册 `codex` provider。每次 `start(spec)` 通过 `ctx.subprocess` 在会话工作目录中启动已安装的 `codex app-server --stdio`，完成 `initialize`/`initialized` 握手，创建持久原生 thread 或用 `thread/resume` 恢复已记录的 thread，并启动一轮。按 thread 传入 `config.mcp_servers.<name> = { url, http_headers, tool_timeout_sec }` 以暴露部署自身的 MCP 端点，`developerInstructions` 承载额外指令，映射后的 approval 与 sandbox 字段选择原生权限级别。文本、推理、命令、文件变更与 MCP 工具活动都转为归一化事件联合，app-server 的四类交互式审批请求经 `spec.approve` 以原生 accept/decline 作答。

## 目录

- [使用本包](#use-this-package)
- [配置](#configuration)
- [权限模式](#permission-modes)
- [审批](#approvals)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 external-harness service 之后、operator 插件之前挂载该 provider：

```ts
import ExternalHarnessCodex from '@deepseek-ai/dsh-external-harness-codex'

await ctx.plugin(ExternalHarnessCodex, {
  codexHome: '/Users/me/.codex-work',
})
```

认证复用用户自己的 Codex 登录（`codex login`）。设置 `codexHome` 会为子 app-server 与状态探测导出 `CODEX_HOME`，从而在无需独立凭据流程的情况下隔离账户。provider 通过 `cli` 报告 CLI 的版本、登录与登录方式（`codex --version`、`codex login status`）；其更新命令为 `codex update`，登录命令为 `codex login`。找不到 CLI 或 CLI 未登录时，一轮会在 app-server 启动前失败，并用一句话给出 `codex login`。

`spec.mcp.name` 服务器上的 `mcpToolCall` 条目成为名为 `mcp__<server>__<tool>` 的 `tool-call`，并以 `mcpTool` 携带条目的 `tool`；其他服务器上的条目不携带 `mcpTool`。

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `codexHome` | 用户 Codex 登录 | 显式 Codex home 目录，以 `CODEX_HOME` 导出给 app-server，用于账户隔离 |
| `codexPath` | 检测 | `codex` 可执行文件的显式路径；未设置时先在 `PATH` 中查找 `codex`，再查 `searchDirectories` |
| `searchDirectories` | `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` | `PATH` 之后查找的目录 |
| `probeTimeoutMs` | `10000` | 每次状态探测的截止时间 |
| `updateTimeoutMs` | `300000` | `codex update` 的截止时间 |
| `autoSandbox` | `danger-full-access` | `auto` 级别的沙箱：`danger-full-access` 让命令可访问整台机器；`workspace-write` 把命令限制在项目内，并把每次越界交给自动审查 |

`spec.env` 中的条目叠加在配置的 home 之上。

<a id="permission-modes"></a>
## 权限模式

| operator 级别 | `approvalPolicy` | `sandbox` | 审批行为 |
|---|---|---|---|
| `supervised` | `on-request` | `workspace-write` | 每个原生审批请求都调用 `spec.approve` |
| `auto-edit` | `on-failure` | `workspace-write` | 沙箱内编辑无需询问；仅当沙箱拒绝某条命令时才询问 |
| `auto` | `on-request`，并设 `approvalsReviewer: auto_review` | `autoSandbox` | 由 Codex 的自动审查（`--approve-for-me` 的 app-server 形式）决定每个审批请求；没有请求会到达 `spec.approve` |
| `full` | `never` | `danger-full-access` | 跳过原生检查，且不产生审批请求 |

<a id="approvals"></a>
## 审批

`item/commandExecution/requestApproval` 与 `item/fileChange/requestApproval` 返回 `accept` 或 `decline`；`item/permissions/requestApproval` 在允许时授予所请求的 profile，拒绝时返回空 profile；`mcpServer/elicitation/request` 返回 `accept` 或 `decline`。`item/tool/requestUserInput` 返回空答案集，因为 operator 不收集交互式输入。

<a id="model-experience"></a>
## 模型体验

间接地，经由 operator 记录为 Session 事件的归一化事件联合。

#### KV Cache effect

无直接影响；Codex 拥有自己的 prompt 缓存。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **每轮一个 app-server**——每轮启动一个新的 app-server，并用 `thread/resume` 延续持久 thread；不支持轮中 steer。
- **非交互式用户输入**——`item/tool/requestUserInput` 返回空答案而非收集答案，因为审批桥只返回 allow/deny。
- **`on-failure` 兼容性**——`auto-edit` 使用 Codex 文档化的 `on-failure` approval policy；Codex 0.162.1 仍接受该值，但其生成的 JSON schema 已不再列出。
- **完全访问下的自动审查**——在默认的 `danger-full-access` 沙箱中，命令无需越界，因此自动审查只会看到 Codex 仍会发出的请求（MCP elicitation、权限请求）；`autoSandbox: workspace-write` 则让每次离开项目的操作都经过它。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

wire 位于 `src/wire.ts`，构建在共享的 `JsonRpcLineTransport` 之上，因此可用 `PassThrough` 流上的脚本化 JSON-RPC 在不启动真实 app-server 的情况下测试握手、通知折叠与所有审批类型。持久 thread 是必需的：被恢复的会话必须能在同一 `CODEX_HOME` 下从磁盘找到，因此 provider 不请求临时 thread。

</details>

---
description: "基于官方 Claude Agent SDK 的 claude-code external-harness provider，支持 MCP 注入、部分流式与原生权限模式。"
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness-claude

[English](README.md) | 中文

## 概述

在 `ctx.externalHarness` 上注册 `claude-code` provider。每次 `start(spec)` 通过官方 `@anthropic-ai/claude-agent-sdk` 驱动用户已安装的 Claude Code CLI，传入工作目录、可选原生 `resume` id、MCP server、`allowedTools` 通配、映射后的权限模式、追加 instructions、凭据环境与可选显式 CLI 路径。`includePartialMessages` 产出实时文本与推理增量；assistant 的 `tool_use`、user 的 `tool_result`、`result` usage 与 API 错误都转为归一化事件联合；名为 `mcp__<spec.mcp.name>__<tool>` 的 `tool_use` 以 `mcpTool` 携带 `<tool>`。原生 Claude Code 设置与登录保持权威。

## 目录

- [使用本包](#use-this-package)
- [配置](#configuration)
- [权限模式](#permission-modes)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 external-harness service 之后、operator 插件之前挂载该 provider：

```ts
import ExternalHarnessClaude from '@deepseek-ai/dsh-external-harness-claude'

await ctx.plugin(ExternalHarnessClaude, {
  credentialRef: 'ANTHROPIC_OAUTH_TOKEN',
  pathToClaudeCodeExecutable: '/usr/local/bin/claude',
})
```

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `credentialRef` | `ANTHROPIC_OAUTH_TOKEN` | 经 `ctx.credentials` 解析并以 `CLAUDE_CODE_OAUTH_TOKEN` 导出给 CLI 的凭据引用；解析为空时使用用户自己的 `claude` 登录 |
| `pathToClaudeCodeExecutable` | SDK 解析 | Claude Code 可执行文件的显式路径 |

provider 不检查 `PATH`，也不回退到其他 harness。在叠加显式凭据与 `spec.env` 之前，会先清除形似凭据的环境变量。

<a id="permission-modes"></a>
## 权限模式

| operator 级别 | 原生模式 | 审批行为 |
|---|---|---|
| `supervised` | `default` | `canUseTool` 对每次工具调用调用 `spec.approve`，绝不模拟授权 |
| `auto-edit` | `acceptEdits` | 文件编辑无需询问即接受 |
| `full` | `bypassPermissions` | 跳过原生检查并设置 `allowDangerouslySkipPermissions` |

<a id="model-experience"></a>
## 模型体验

间接地，经由 operator 记录为 Session 事件的归一化事件联合。

#### KV Cache effect

无直接影响；SDK 自身的 prompt 缓存行为不变。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **每轮一次 query**——每轮启动一次 SDK query，并以 `resume` 延续线程；不支持轮中 steer。
- **不重复文本块**——由于 `includePartialMessages` 始终开启，assistant 消息的文本与思考块被丢弃，改以流式增量为准；将来的非流式模式需重新审视该映射。
- **CLI 启动延迟**——冷主机上首次 query 可能较慢；provider 不额外设置启动超时。
- **Claude Code 自身的工具搜索保持默认**——随附的 Claude Code 2.1.263 在 `ENABLE_TOOL_SEARCH` 为 `true` 时，或在默认的 `auto` 下 MCP 工具定义超过上下文窗口 10% 时，把这些定义延后到内置工具搜索之后，且仅对 Anthropic 第一方主机生效；服务器配置的 `alwaysLoad` 可退出。provider 两者都不设置，父进程的 `ENABLE_TOOL_SEARCH` 会透传。MCP host 自身的延后（[mcp-host](../../mcp/mcp-host/README.zh.md#deferring-tools)）对每个 harness 都有效，并使列举远低于 `auto` 阈值；`ENABLE_TOOL_SEARCH=true` 还会延后直接工具。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

映射位于 `src/messages.ts`，隐藏在一个窄结构消息接口之后，因此可用录制的 SDK 消息 fixture 在不发起真实 API 调用的情况下测试。使用 SDK 默认的进程启动；provider 仅负责调用方中止监听器以及 `interrupt`/`close` 清理。

</details>

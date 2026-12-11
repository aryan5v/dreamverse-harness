---
description: "external 包组：外部 harness provider seam、在 harness 上驱动会话的 operator，以及 Claude Code 与 OpenCode provider。"
kind: "package-group"
---

# external/ — 外部 harness operator 家族

[English](README.md) | 中文

## 概述

external 包家族让一次对话在外部编码 harness 而非 DSH 循环上运行每一轮。`dsh-external-harness` 定义 provider 注册表与归一化事件联合；`dsh-operator-external` 为每个 provider 注册一个会话 operator，并把 harness 的活动记录为普通 Session 事件；`dsh-external-harness-claude` 通过官方 Agent SDK 驱动用户已安装的 Claude Code CLI；`dsh-external-harness-opencode` 通过 OpenCode HTTP API 驱动一个自有的 `opencode serve` 进程组。DreamVerse UI、Remote、持久化与各类渲染器无需改动，因为 operator 写入的正是循环所写的 turn、消息、工具、审批与流式记录。
external 包家族让一次对话在外部编码 harness 而非 DSH 循环上运行每一轮。`dsh-external-harness` 定义 provider 注册表与归一化事件联合；`dsh-operator-external` 为每个 provider 注册一个会话 operator，并把 harness 的活动记录为普通 Session 事件；`dsh-external-harness-claude` 通过官方 Agent SDK 驱动用户已安装的 Claude Code CLI，`dsh-external-harness-codex` 则通过 JSON-RPC 协议驱动用户已安装的 Codex app-server。DreamVerse UI、Remote、持久化与各类渲染器无需改动，因为 operator 写入的正是循环所写的 turn、消息、工具、审批与流式记录。

## 目录

- [包](#packages)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 角色 | ctx key |
|---|---|---|
| [`external-harness/`](external-harness/README.zh.md) | 定义 external-harness service、provider 契约与归一化事件联合 | `ctx.externalHarness` |
| [`operator-external/`](operator-external/README.zh.md) | 为每个 provider 注册一个会话 operator 并驱动其轮次 | 注册到 `ctx.agents` |
| [`external-harness-claude/`](external-harness-claude/README.zh.md) | 基于官方 Agent SDK 提供 `claude-code` provider | 注册到 `ctx.externalHarness` |
| [`external-harness-opencode/`](external-harness-opencode/README.zh.md) | 基于自有的 `opencode serve` 进程组提供 `opencode` provider | 注册到 `ctx.externalHarness` |
| [`external-harness-codex/`](external-harness-codex/README.zh.md) | 基于已安装的 `codex app-server` JSON-RPC 协议提供 `codex` provider | 注册到 `ctx.externalHarness` |

<a id="dev-note"></a>
## 开发备注

无。

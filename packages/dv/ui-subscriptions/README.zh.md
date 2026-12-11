---
description: "在 DreamVerse 设置 → 模型页面使用 ChatGPT 登录，使导演 LLM 可以使用 openai-codex 路由。本页说明该卡片、写入的设置和主机要求。"
kind: "package-reference"
---

# @dv/ui-subscriptions

[English](README.md) | 中文

## 概述

在 DreamVerse 设置 → 模型页面使用 ChatGPT 登录，使导演 LLM 可以使用 `openai-codex` 路由。本页说明该卡片、写入的设置和主机要求。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

在 **设置 → 模型** 的 **添加连接** 中，从 LLM 提供商里选择 **ChatGPT**。**使用 ChatGPT 登录** 启动主机的 `llm-pi-ai/openai-codex` 授权流程，显示其页面链接和代码，并在流程以已授权结束后写入 `openai-codex` 路由。已连接的登录在 **你的连接** 下显示为一行，带有状态和 **断开**，其模型与其他 LLM 提供商的模型一样出现在模型表和输入框的 LLM 选择器中。**退出登录** 先退出流程，再移除路由。主机未挂载 Remote `authorization` 命名空间时，卡片显示“此主机不支持使用 ChatGPT 登录。”

这张卡片是为 `openai-codex` 路由提供 ChatGPT 登录的唯一途径。Claude 订阅令牌（`claude setup-token`）或 OpenCode Go 密钥填入 LLM 提供商中的 `anthropic` 或 `opencode-go` 行。在 Claude Code、Codex 或 OpenCode 上运行的对话改用各 CLI 自己的登录，显示在 **编程智能体** 下（[`@dv/ui-shell`](../ui-shell/README.zh.md)）。

<a id="understand-the-implementation"></a>
## 理解实现

Remote `authorization` 命名空间就绪后，该卡片作为 `SubscriptionCard` 注册到 `ctx.dvSubscriptions`（[`@dv/ui-kit/cloud-subscriptions.ts`](../ui-kit/src/client/cloud-subscriptions.ts)）；`@dv/ui-shell` 绘制其行和图块，并在卡片已连接时把对应路由显示为该卡片。路由写入通过带版本校验的 `llm-pi-ai` 配置表单（`host.ts`）。卡片通过 `sign-in.ts` 中的本地接口访问授权控制器的 Remote `authorization` 命名空间。

<a id="model-experience"></a>
## 模型体验

无，因为卡片不添加提示词；`openai-codex` 路由上的请求是记录在会话日志中的普通 LLM 请求。

#### KV 缓存影响

无。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- OpenAI 可能拒绝来自其自家工具之外的客户端的订阅；即使首个请求随后被拒绝，卡片仍会显示路由已连接。
- 该卡片需要主机上有授权控制器，且其 `llm-pi-ai/openai-codex` 流程在控制器允许列表中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文</summary>

测试使用内存中的主机和授权替身。此环境中未使用真实订阅验证。

</details>

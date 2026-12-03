---
description: "在 DreamVerse 设置 → 模型页面连接 Claude、ChatGPT 或 OpenCode Go 订阅，并把其模型用作操作员 LLM。本页说明各卡片、写入的设置和主机要求。"
kind: "package-reference"
---

# @dv/ui-subscriptions

[English](README.md) | 中文

## 概述

在 DreamVerse 设置 → 模型页面连接 Claude、ChatGPT 或 OpenCode Go 订阅，并把其模型用作操作员 LLM。本页说明各卡片、写入的设置和主机要求。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

在 **设置 → 模型** 的 **添加连接** 中，选择 **订阅** 下的卡片。已连接的订阅在 **你的连接** 下显示为一行，带有状态和 **断开**，其模型与其他 LLM 提供商的模型一样出现在模型表和输入框的 LLM 选择器中。

- **Claude。** 在你的电脑上运行 `claude setup-token`，把令牌（`sk-ant-oat01-…`）粘贴到密码框，并可为账户命名。**连接** 会写入 `llm-pi-ai` 的 `anthropic` 路由（`apiKeyEnv: ANTHROPIC_OAUTH_TOKEN`），然后把令牌保存在该引用下。标签成为路由的 `displayName`。令牌不会再次显示。若 `anthropic` 路由已使用其他凭据（例如 API 密钥），卡片会在替换前询问。**断开** 仅在路由使用 `ANTHROPIC_OAUTH_TOKEN` 时移除路由，然后移除令牌。
- **ChatGPT。** **使用 ChatGPT 登录** 启动主机的 `llm-pi-ai/openai-codex` 授权流程，显示其页面链接和代码，并在流程以已授权结束后写入 `openai-codex` 路由。**退出登录** 先退出流程，再移除路由。主机未挂载 Remote `authorization` 命名空间时，卡片显示“此主机不支持使用 ChatGPT 登录。”
- **OpenCode Go。** 粘贴 API 密钥。**检查** 使用候选密钥列出模型，不保存密钥。**连接** 写入 `opencode-go` 路由（`apiKeyEnv: OPENCODE_API_KEY`），然后保存密钥。

<a id="understand-the-implementation"></a>
## 理解实现

每张卡片是在 `ctx.dvSubscriptions`（[`@dv/ui-kit/cloud-subscriptions.ts`](../ui-kit/src/client/cloud-subscriptions.ts)）上注册的 `SubscriptionCard`；`@dv/ui-shell` 绘制行和图块，并在卡片已连接时把对应路由显示为该卡片。路由写入通过带版本校验的 `llm-pi-ai` 配置表单，凭据写入通过 Remote `credentials` 命名空间，按此顺序进行。Claude 和 OpenCode Go 共用一个面板和一组路由操作（`KeyPanel.tsx`、`host.ts`）。ChatGPT 卡片通过 `sign-in.ts` 中的本地接口访问授权控制器（PR #94）的 Remote `authorization` 命名空间；接入该控制器包时只需修改这个文件。

<a id="further-exploration"></a>
## 进一步探索

`claude setup-token` 参阅 [Claude Code 认证指南](https://docs.claude.com/en/docs/claude-code/authentication)。

<a id="model-experience"></a>
## 模型体验

### 请求上下文与条件

#### 模型看到的内容

卡片不添加提示词。使用订阅令牌的 `anthropic` 路由请求会带有 pi-ai 的 Claude Code 身份系统块，它属于适配器，并与请求的其余部分一起出现在会话日志中。

#### Token 影响

Claude Code 身份块为订阅令牌路由上的每个请求增加一段简短的固定系统前缀。

#### KV 缓存影响

该前缀对每条路由固定不变，因此不会破坏会话内的前缀缓存。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- Anthropic 或 OpenAI 可能拒绝来自其自家工具之外的客户端的订阅；即使首个请求随后被拒绝，卡片仍会显示路由已连接。
- ChatGPT 卡片需要主机上有授权控制器，且其 `llm-pi-ai/openai-codex` 流程在控制器允许列表中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者上下文</summary>

测试使用内存中的主机和授权替身。此环境中未使用真实订阅验证。

</details>

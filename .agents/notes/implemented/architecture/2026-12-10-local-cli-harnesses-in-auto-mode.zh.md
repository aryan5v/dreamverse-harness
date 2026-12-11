# Agent Note: 外部 harness 以自动模式在本机 CLI 自己的登录上运行

Status: implemented

[English](2026-12-10-local-cli-harnesses-in-auto-mode.md) | 中文

## Problem

DreamVerse 是界面；对话在 Claude Code、Codex 或 OpenCode 上运行时，由它们完成工作。各 provider 已偏离用户在本机运行这些工具的方式。Claude Code 回退到 Agent SDK 自带的 CLI，并通过 `claude setup-token` 卡片登录；Codex 运行随包附带的副本；OpenCode 从应用内卡片拿到 `OPENCODE_API_KEY`。operator 默认为 `supervised`，每条命令都要等待 DreamVerse 审批，harness 也无从得知它可以修复模型服务器或 DreamVerse 本身。模型页面显示三张订阅卡片，其状态无法说明对话能否真正开始。

## Decision

每个 provider 运行用户安装并登录的 CLI。Service Definition 中的 [`LocalCli`](../../../../packages/external/external-harness/src/cli.ts) 定位可执行文件（配置的路径，否则 `PATH`，再查配置的常见目录），通过有界的只读探测读取版本与登录（`claude auth status --json`、`codex login status`、`opencode auth list`），缓存结果直到显式刷新，并运行 CLI 自己的更新命令。provider 把它发布为可选的 `ExternalHarnessProvider.cli`。Claude Code 使用自己的登录运行，除非配置的凭据引用能够解析；OpenCode 同理；Codex 从检测到的可执行文件启动 `codex app-server`，而非随包附带的副本。CLI 缺失或未登录时，一轮以一句给出应运行命令的话失败。

operator 的默认权限级别是新的 `auto`：Claude Code 的 `auto` 分类器模式；Codex 的自动审查（`approvalsReviewer: auto_review`，即 `--approve-for-me` 的 app-server 形式），沙箱可配置，默认 `danger-full-access`；OpenCode 的全部允许规则集，因为 OpenCode 没有审查器。`supervised`、`auto-edit` 与 `full` 仍可通过经过校验的 `permissionMode` 字段选择；`full`（`bypassPermissions`、`never`）从不作为默认值。会话第一轮以一条记入日志的 `user/message`（来源 `operator-external`，形式 `instructions`）开头，指出 harness 根目录与 `DSH_HOME`，使 harness 可以检查并修复它们。

[`dsh-operator-external`](../../../../packages/external/operator-external/README.zh.md#cli-routes) 通过两条经过认证的路由提供 CLI 状态与固定的更新命令。模型页面用 T3 Code provider 设置风格的 **编程智能体** 列表取代 Claude 和 OpenCode Go 订阅卡片：版本、“已登录 · 套餐 / 未登录 / 未安装”、重新检查、在原处显示输出的更新，以及显示 CLI 登录命令供复制的登录。**对话运行于** 菜单禁用 CLI 无法运行的 operator。ChatGPT 登录卡片保留，因为它是为导演 LLM 的 `openai-codex` 路由提供 ChatGPT 登录的唯一途径；Claude 令牌与 OpenCode Go 密钥仍可通过 `anthropic` 与 `opencode-go` 提供商行用于导演。

## Alternatives considered

**为 harness 保留应用内登录卡片。** 粘贴的令牌或密钥重复了 CLI 已有的登录，会与之偏离，还可能让 harness 登录到与用户终端不同的账户。使用 CLI 自己的登录意味着只有一个账户、一个修复位置。

**从浏览器运行登录命令。** T3 Code 以捕获的 `BROWSER` 运行 `claude auth login`，并使用 Codex 的 `account/login/start`。这需要为每个 CLI 搭建交互式进程管线，且无法在不触碰用户真实登录的情况下在此验证；显示固定命令并提供复制操作即可满足同样需求，且不新增进程界面。

**默认使用 `full`。** 绕过模式会移除所有检查，包括 CLI 自己的分类器或审查器。`auto` 给 harness 同样的机器访问权限，同时保留 CLI 自己的安全审查。

**Codex `auto` 仅使用工作区沙箱。** T3 Code 把 Codex 的审查器与 `workspace-write` 搭配。此处的目标是让 harness 能修复项目之外的模型服务器与 DreamVerse，因此默认 `danger-full-access`，并提供 `autoSandbox: workspace-write`。

**把 CLI 状态放进新包。** 状态属于各 provider，路由属于已经消费 provider 注册表的 operator 插件；新包只会增加一个只有一个消费方的 seam。

## Consequences

对话运行的工具、版本与账户与用户在终端中运行的一致，模型页面也会显示它能否开始。harness 默认具有整机访问权限；它与机器之间只有 CLI 自己的分类器或审查器，而 Codex 在 `danger-full-access` 下时，审查器只会看到 Codex 仍会发出的请求。Codex 现在依赖本机安装的、使用本 provider 所针对的 app-server 协议的 `codex`。第一轮说明每个会话只增加约 50 个 token，并引入 `operator-external` 消息来源。登录仍在终端中完成。

---
description: "opencode external-harness provider：通过 OpenCode HTTP API 驱动的自有 `opencode serve` 进程组，支持 MCP 注入、审批桥接与孤儿进程台账。"
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness-opencode

[English](README.md) | 中文

## 概述

在 `ctx.externalHarness` 上注册 `opencode` provider。每次 `start(spec)` 都会以分离进程组的形式，在一个空闲 loopback 端口上启动用户已安装的 `opencode serve`，并生成 `OPENCODE_SERVER_PASSWORD`；等待其健康端点；把该进程组记录到自有服务器台账；创建或恢复原生会话；通过 `mcp.add` 注入部署方 MCP 端点；最后用 `session.promptAsync` 提交 prompt。归一化事件联合从服务器的 `/event` 流转译而来：文本与推理增量、工具调用与结果、来自 assistant 消息的终态 usage，以及 `session.error`。权限请求转为 `spec.approve` 决策，并以 `permission.reply` 回复。OpenCode 保有自己的循环、模型选择、原生权限规则与已存储的登录。

## 目录

- [使用本包](#use-this-package)
- [配置](#configuration)
- [一轮如何运行](#how-a-turn-runs)
- [权限模式](#permission-modes)
- [事件映射](#event-mapping)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在 external-harness service 之后、operator 插件之前挂载该 provider：

```ts
import ExternalHarnessOpencode from '@deepseek-ai/dsh-external-harness-opencode'

await ctx.plugin(ExternalHarnessOpencode, {})
```

provider 运行主机上安装的 `opencode`，并通过 `cli` 报告其版本及持有凭据的 provider（`opencode --version`、`opencode auth list`）。其更新命令为 `opencode upgrade`，登录命令为 `opencode auth login`。

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `opencodePath` | 检测 | `opencode` 可执行文件的显式路径；未设置时先在 `PATH` 中查找 `opencode`，再查 `searchDirectories` |
| `searchDirectories` | `~/.opencode/bin`、`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` | `PATH` 之后查找的目录 |
| `probeTimeoutMs` | `10000` | 每次状态探测的截止时间 |
| `updateTimeoutMs` | `300000` | `opencode upgrade` 的截止时间 |
| `credentialRef` | 未设置 | 可选，经 `ctx.credentials` 解析并以 `OPENCODE_API_KEY` 导出给服务器的凭据引用；未设置或解析为空时，服务器使用用户自己的 `opencode auth login` |
| `model` | OpenCode 自行选择 | 可选的 `provider/model`，传给会话创建与 prompt |
| `serverStartTimeoutMs` | `20000` | 自有服务器应答健康端点的最长时间 |
| `ledgerDirectory` | `<tmpdir>/dsh-external-harness-opencode` | 保存每个自有服务器 `<pgid>.json` 条目的目录 |

provider 从不连接不是自己启动的服务器，因此 MCP 注入不会泄漏到共享服务器。在叠加显式凭据与 `spec.env` 之前，会先清除形似凭据的环境变量。

<a id="how-a-turn-runs"></a>
## 一轮如何运行

`start(spec)` 解析可选凭据与检测到的可执行文件；找不到 CLI，或没有解析出凭据且 `opencode auth list` 没有凭据时，以一句给出 `opencode auth login` 的话失败。随后预留空闲 loopback 端口、以分离进程组启动 `opencode serve --hostname=127.0.0.1 --port=<port>`，并在就绪之前写入台账，使 spawn 到 ready 之间的崩溃仍可回收。随后轮询 `/global/health`，直到服务器应答或超时；失败时带上子进程自身的输出并明确报错。该 run 创建会话（或复用 `spec.resumeId`）、在提交 prompt 之前订阅 `/event`、用 `mcp.add` 注册 `spec.mcp`，并通过 `session.promptAsync` 提交 `spec.prompt`（`spec.instructions` 作为 system prompt，模型使用固定值）。

`interrupt()` 发送 `session.abort`；`dispose()` 关闭事件订阅并杀掉整个进程组。销毁是幂等的，并在每条终止路径上执行。

<a id="permission-modes"></a>
## 权限模式

| operator 级别 | OpenCode 规则集 | 审批行为 |
|---|---|---|
| `supervised` | `*` 询问，只读类别允许 | 每个 `permission.asked` 都调用 `spec.approve`，并以 `once` 或 `reject` 回复 |
| `auto-edit` | `*` 询问，`edit` 与只读类别允许 | 编辑无需询问即可继续；其他请求仍调用 `spec.approve` |
| `auto` | `*` 允许 | OpenCode 没有自动审查，因此 `auto` 使用最宽松的规则集；不会有请求到达对话 |
| `full` | `*` 允许 | 不会有请求到达对话 |

规则集按顺序排列，使具体 allow 覆盖宽泛的 ask；provider 绝不合成 harness 不具备的模式。

<a id="event-mapping"></a>
## 事件映射

| OpenCode 事件 | 归一化事件 |
|---|---|
| 会话创建 | 带原生会话 id 的 `turn-started` |
| `message.part.updated` / `message.part.delta` 的文本与推理 | `text-delta` / `reasoning-delta`，只发出每帧新增的增量 |
| `message.part.updated` 工具的 pending、running、completed、error | 先 `tool-call`，再带 harness 输出与错误标记的 `tool-result`；名为 `<server>_<tool>`（`spec.mcp.name` 中 `[A-Za-z0-9_-]` 之外的字符替换为 `_`）的工具以 `mcpTool` 携带 `<tool>` |
| `message.updated` 的 assistant tokens | 汇总进 `turn-completed` 的 usage |
| `session.idle` | 带累计 usage 的 `turn-completed` |
| `session.error` | 带 harness 错误名与详情的 `error` |
| `permission.asked` | 经 `spec.approve` 与 `permission.reply` 答复，绝不作为模型事件出现 |

<a id="model-experience"></a>
## 模型体验

间接地，经由 operator 记录为 Session 事件的归一化事件联合。

#### KV Cache effect

无直接影响；OpenCode 自身的 prompt 缓存行为不变。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **仅自有服务器**——provider 始终启动自己的 `opencode serve`；连接用户提供的外部服务器尚未实现，因此 MCP grant 绝不会注入到可能共享的服务器。
- **仅经典事件家族**——映射消费经典的 `message.*`、`session.idle`、`session.error` 与 `permission.asked` 帧；较新的 `session.next.*` 家族被忽略。
- **每轮一个服务器**——每轮都会启动并停止自己的服务器，因此首 token 延迟每轮都包含服务器启动；带空闲 TTL 的共享自有服务器是可能的后续工作。
- **PID 复用注意事项**——台账通过所属 harness 进程 id 识别孤儿；若该 id 被复用，孤儿可能在该进程退出前被误判为存活。下一次所有权变化时该条目仍会被清除。
- **Windows 无进程组 kill**——台账与销毁对 POSIX 进程组发信号；Windows 上回退为只杀直接子进程，因此孤儿后代不会被回收。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

不使用 OpenCode SDK。`src/client.ts` 用 HTTP Basic（`opencode:<password>`）携带服务器密码，直接发起文档化的 `fetch` 路由；`src/events.ts` 在窄结构读取接口之后保存纯事件映射，因此可用录制帧在无实时服务器的情况下测试。`src/ledger.ts` 记录每个自有进程组，并且只回收所属 harness 进程已消失的条目。spec 用进程内假 HTTP 服务器覆盖协议路径，用假可执行 shim 覆盖 spawn 路径，因此不需要真实 `opencode` 二进制。

</details>

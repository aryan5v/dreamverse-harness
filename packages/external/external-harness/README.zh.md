---
description: "external-harness Service Definition：命名 provider 注册表，以及会话 operator 所驱动的归一化 provider、run 与事件契约。"
kind: "package-service"
---

# @deepseek-ai/dsh-external-harness

[English](README.md) | 中文

## 概述

定义 `ctx.externalHarness`，即由外部编码 harness 驱动会话的能力 seam。provider 以唯一名称注册，声明其 `resume`、`steer`、`approvals` 能力和描述主机上已安装 CLI 的可选 `cli`，并提供唯一的 `start(spec)` 操作来运行一轮并产出归一化事件流。该包拥有注册表以及 provider、run、事件契约；具体 provider 与 operator 消费方是独立包。注册受 effect 作用域管理，处置该贡献即撤回 provider。

## 目录

- [使用本包](#use-this-package)
- [Provider 契约](#provider-contract)
- [事件词汇表](#event-vocabulary)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

挂载 service，并为每个 harness 注册一个 provider：

```ts
import ExternalHarnessService from '@deepseek-ai/dsh-external-harness'

await ctx.plugin(ExternalHarnessService)
const dispose = ctx.externalHarness.registerProvider({
  name: 'my-harness',
  displayName: 'My Harness',
  capabilities: { resume: true, steer: false, approvals: true },
  async start(spec) { /* return a run */ },
})
```

`registerProvider` 返回精确的 Cordis effect disposer；重名会抛错，`external-harness/provider-added` 监听器抛错会回滚本次注册。`get(name)` 返回单个 provider，`list()` 按插入顺序返回名称，`providers()` 返回各值。

<a id="provider-contract"></a>
## Provider 契约

`ExternalHarnessProvider.start(spec)` 接收已解析的工作目录、prompt、可选原生 resume id、权限级别、MCP 授权、instructions、环境变量、中止信号与审批桥。它返回 `ExternalHarnessRun`，暴露 `nativeId()`、归一化 `events` 流、`interrupt()` 与 `dispose()`。provider 自行负责进程与连接清理；service 不保存任何 run 状态。

operator 每次部署解析一次 `permissionMode`。provider 将 `supervised`、`auto-edit`、`auto`、`full` 映射到自身原生模式，绝不模拟不受支持的模式；`supervised` 对每次工具调用询问 `spec.approve`，`auto` 选择 harness 自己的自动审查模式并可访问整台机器。

运行主机 CLI 的 provider 设置 `cli`：`status(refresh)` 从缓存的只读探测返回 `{ installed, path?, version?, signedIn, plan? }`，`update()` 运行 CLI 自己的更新命令，`loginCommand`/`updateCommand` 给出固定命令。`plan` 是订阅或登录方式标签；从不携带邮箱地址或账户 id。`LocalCli` 为内置 provider 实现这些：先查配置的路径，否则在 `PATH` 中查找命令名，再查配置的常见目录；通过 `ctx.subprocess` 带截止时间运行 `--version` 与登录探测；CLI 缺失或未登录时，`ready(requireSignIn)` 以一句给出应运行命令的话失败。

<a id="event-vocabulary"></a>
## 事件词汇表

`ExternalHarnessEvent` 是封闭联合：`turn-started`、`text-delta`、`reasoning-delta`、`message`、`tool-call`、`tool-result`、`turn-completed`、`error`。provider 对同一内容要么发出 `text-delta`/`reasoning-delta` 增量，要么发出整条 `message`，二者不可兼发，以便 operator 恰好结算一条 assistant 消息。指向 spec 的 MCP 端点的 `tool-call` 以 `mcpTool` 携带该端点自身的工具名（不含 harness 的服务器名前缀），以便 operator 记录部署工具。

<a id="model-experience"></a>
## 模型体验

无，因为注册表只记录 provider 实现，本身不追加任何模型上下文。

#### KV Cache effect

注册不改变模型请求。provider 自有事件经由 operator 决定各自的请求前缀影响。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>

- **run 状态留在消费方**——service 不保存 run、原生 id 或进程台账；`dsh-operator-external` 负责轮次记账与处置。
- **每个名称一个 provider 实例**——若同一 harness 需要多个账号，则以不同名称注册多个 provider。
- **暂无 steer 直通**——契约声明 harness 是否接受 steer，但当前没有 provider 声明支持；operator 会把 steer 排队到下一轮。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

事件联合刻意小于完整会话模型：它只携带 operator 可映射到既有 Session 事件与实时 assistant 帧的内容，因此客户端无需新增任何 node 定义。

</details>

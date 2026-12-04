---
description: "宿主侧 MCP 服务器：通过 Streamable HTTP 和可撤销的按会话 bearer 授权，把一个在线 DSH 会话的工具暴露给外部 agent harness。"
kind: "package-reference"
---

# @deepseek-ai/dsh-mcp-host

[English](README.md) | 中文

## 概述

`dsh-mcp-host` 把一个在线 DSH 会话的工具提供给外部 agent harness。`ctx.mcpHost.open(options)` 会铸造一个不透明 bearer token，绑定到会话 id 和工具允许列表，然后返回 Streamable HTTP URL 与 `Authorization` 头。宿主只保存 token 的 SHA-256 摘要，用会话过滤后的工具 schema 回答 `tools/list`，并通过 `ctx.tools.execute` 运行 `tools/call`。token 在空闲超时后过期，`revoke()` 使单个授权失效，销毁时撤销全部授权并关闭 loopback 监听器。带 `direct` 谓词的授权只列出它接受的工具以及 `find_tools` 和 `call_tool` 两个网关工具，由它们访问其余工具。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在需要让在线会话的工具从 harness 外部可达的位置加载本插件，然后为每个 harness 实例打开一个授权。

### 配置

```yaml
- name: '@deepseek-ai/dsh-mcp-host'
  config:
    port: 0
    idleTimeoutMs: 1800000
    findToolsLimit: 20
```

`port` 是 loopback TCP 端口；`0`（默认）请求由操作系统分配的临时端口，之后可用 `ctx.mcpHost.port` 读取实际绑定值。监听器始终绑定 `127.0.0.1`，没有地址字段。`idleTimeoutMs` 是最近一次认证请求之后的授权存活时间，默认 30 分钟，校验范围为一秒到 24 小时。`findToolsLimit` 限制单次 `find_tools` 调用返回的搜索匹配数，默认 20，校验范围为 1 到 200。

### 打开授权

```ts
const grant = ctx.mcpHost.open({
  sessionId,
  allow: name => name.startsWith('dv_') || name.startsWith('mcp__'),
  name: 'dreamverse',
})
// Point the external harness at grant.url with grant.headers.
process.env.MCP_SERVERS = JSON.stringify({ dreamverse: { url: grant.url, headers: grant.headers } })
// Later, when the harness exits:
grant.revoke()
```

`open` 返回 `{ url, headers, revoke }`。`headers` 为 `{ authorization: 'Bearer <token>' }`；原始 token 不会出现在其他任何地方。同一宿主上的所有授权共享同一个 URL，仅靠 bearer token 区分，因此无法附加请求头的 harness 不能使用该端点。

`allow` 同时作用于列举和调用：被它拒绝的名称不会出现在 `tools/list`，也会被 `tools/call` 拒绝。`name` 是 harness 显示的 MCP 服务器名，默认为 `dsh`。

<a id="deferring-tools"></a>
### 延后工具

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-mcp-host'
import type { SessionId } from '@deepseek-ai/dsh-session'

declare const ctx: Context
declare const sessionId: SessionId

const grant = ctx.mcpHost.open({
  sessionId,
  allow: name => name.startsWith('dv_'),
  direct: name => ['dv_proj_state', 'dv_shot_render'].includes(name),
})
```

`direct` 是可选的。缺省时，`tools/list` 包含每个允许的工具，授权没有网关工具。提供时，`tools/list` 包含 `direct` 接受的允许工具以及两个网关工具，其余每个允许的工具都被延后：

- `find_tools` 接受 `{ query?, names? }`。`query` 按空白和下划线拆分成词，不区分大小写地与每个延后工具的名称和描述匹配，返回按匹配词数排序、至多 `findToolsLimit` 条的 `{ matches: [{ name, summary }], omitted? }`；`summary` 是描述的第一句。`names` 对任意允许的工具返回 `{ tools: [{ name, description, inputSchema }], unknown? }`。它的描述携带延后工具的纯名称目录，每个下划线前缀一行，例如 `dv_timeline_*: clip_add, clip_move`。
- `call_tool` 接受 `{ name, arguments? }`，以与直接调用相同的允许检查、`ctx.tools.execute` 流水线、审批行为和结果转换运行所指定的工具。无效输入或授权无法运行的工具返回一个指明该工具的 MCP 工具错误。

延后只改变列举：只有 `allow` 决定授权可以调用什么，因此按名称直接调用的延后工具仍会运行。对于带延后工具的授权，名为 `find_tools` 或 `call_tool` 的会话工具会使 `tools/list` 失败，因为网关会遮蔽它。

### 安全模型

- 端点只绑定 loopback；远程访问不在范围内。
- token 具有 256 位熵，且以 SHA-256 摘要保存，因此授权表不是凭据存储。
- 授权只准予指定会话和允许列表内的工具；它不会准予其他会话、文件系统访问或过滤之外的任何工具。
- 已通过认证的请求保留其捕获的访问权；`revoke()` 会拒绝后续请求，但不会取消已经在途的工作。
- 插件销毁时清空全部授权并关闭监听器。

-----

<a id="understand-the-implementation"></a>
## 理解实现

激活时构建一个 `createMcpHandler` Streamable HTTP 处理器和一个 `node:http` 监听器。每个 HTTP 请求先在在线授权表中认证其 `Authorization: Bearer` 头——刷新该授权的空闲期限并丢弃已超时的授权——之后才会到达 MCP 处理器。MCP 工厂通过以每请求 `AuthInfo` 对象为键的 `WeakMap` 取得该请求捕获的访问权（处理器在两个协议时代都把该对象原样传给工厂，而 SDK 会为 2025 时代的流量克隆 `Request`），因此在认证与处理器构建之间被撤销的授权会得到一个拒绝两种方法的服务器，而不会泄露其他授权的工具。

| 源码 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `McpHost` 服务：配置、授权、bearer 认证、监听器生命周期 |
| [`src/server.ts`](src/server.ts) | 每请求的低层 MCP `Server`：针对单个会话的 `tools/list` 与 `tools/call` |
| [`src/gateway.ts`](src/gateway.ts) | 延后暴露：网关工具定义、延后目录、`find_tools` 与 `call_tool` 输入解析 |
| [`src/convert.ts`](src/convert.ts) | 工具结果到 `CallToolResult` 的投影，包括持久化图像 |
| [`src/token.ts`](src/token.ts) | token 铸造、哈希与 `Authorization` 解析 |
| [`src/types.ts`](src/types.ts) | `McpHostGrant`、`McpHostOpenOptions` 以及内部访问记录 |

### 提供工具

`tools/list` 用 `ctx.agents.get(sessionId)` 解析在线 agent，取 `ctx.tools.schemas(agent)`，按 `allow` 过滤，并用 MCP 工具 schema 校验每个定义。没有在线 agent 的会话会返回一个说明该情况的 MCP 错误。

`tools/call` 会重新检查允许列表和会话可见的定义，然后运行 `ctx.tools.execute({ callId, name, arguments, agent, signal })`，转发 MCP 请求的中止信号和调用 id。被禁止、缺失或未知的工具返回 MCP `method not found` 错误；经由 `call_tool` 时，同样的拒绝是一个 MCP 工具错误。落定的结果被投影为 MCP `CallToolResult`：文本块保持文本，持久化图像引用经 `ctx.attachments` 读取后以 base64 图像块发送，其他所有块变成说明性文本块，执行失败时设置 `isError`。

### 授权生命周期

每个已认证请求都会刷新授权的 `lastUsedAt`；在空闲超过 `idleTimeoutMs` 后到达的请求会删除该授权并收到 `401 Unauthorized`。`revoke()` 会立即删除授权。插件销毁时清空整张表、停止接受连接并关闭 MCP 处理器，使在途交换被中止。

本包不发布运行时不变式伴随模块：授权、访问捕获和工具过滤都是效果拥有的状态，由同一请求路径读写，因此没有可对账的独立观测。

-----

<a id="further-exploration"></a>
## 进一步探索

- [MCP client](../mcp-client/README.zh.md) — 反方向：harness 工具调用外部 MCP 服务器。
- [Tools subsystem](../../../docs/subsystems/tools.zh.md) — 每次 MCP 调用都要经过的执行流水线所在注册表。
- [Attachments](../../attachment/attachment/README.zh.md) — `tools/call` 以 base64 读回的持久化图像引用。

-----

<a id="model-experience"></a>
## 模型体验

### 带延后工具的授权的网关工具

#### 模型看到什么

外部 harness 的模型看到授权的 `tools/list`：会话的直接工具及其注册定义，以及当有任何允许的工具被延后时的 `find_tools` 和 `call_tool`。`call_tool` 的描述是 "Run one tool this server provides but does not list. Read its input schema with find_tools first, then pass the tool name and its arguments."。`find_tools` 的描述是下面的固定文本，后接延后目录，每组一行 `<prefix>_*: <member>, <member>`。结果是 JSON 文本：`find_tools` 返回带首句摘要的匹配或完整定义，`call_tool` 返回所指定工具转换后的结果。DSH 模型看不到本包的任何内容。

##### 目录之前的 `find_tools` 描述

```markdown
Search and describe the tools this server provides but does not list. Pass `query` to match words against tool names and descriptions, or `names` to read full descriptions and input schemas. Run a found tool with call_tool. Unlisted tools:
```

#### Token 影响

列举随每次 harness 请求发送。以 DreamVerse 工具集为例，列出全部 70 个暴露工具占 74,539 个字符（按每 token 四个字符约 18,600 token）；DreamVerse bundle 的 16 个直接工具加上网关占 19,121 个字符（约 4,800 token），其中两个网关定义占 1,721 个字符。一个延后工具在会话中首次调用前多出一次 `find_tools` 调用及其结果；之后其 schema 留在该会话的上下文中。

#### KV Cache 影响

授权的列举只在会话工具集变化时改变，因此在轮次之间保持为 harness 请求的稳定前缀。`find_tools` 和 `call_tool` 的结果像任何工具结果一样追加到 harness 会话中。本包不发送任何 DSH 模型请求。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限 loopback。** 监听器绑定 `127.0.0.1`；其他机器上的 harness 需要外部隧道才能访问，而本包不提供隧道。
- **只有工具，没有资源或提示。** `tools/list` 和 `tools/call` 就是全部接口；不提供 MCP 资源、提示和订阅。
- **每个宿主一个 URL。** 所有授权共享端点并靠 bearer token 区分，因此无法附加 `Authorization` 头的 MCP 客户端配置不能使用该端点。
- **延后工具需要一次往返。** harness 模型在首次调用延后工具前要通过 `find_tools` 读取其 schema，harness 自己的界面显示网关工具名；operator 记录的是所指定的工具（[operator-external](../../external/operator-external/README.zh.md#mcp-grant)）。
- **撤销不会取消在途工作。** 在 `revoke()` 之前已认证的请求会按其捕获的访问权完成。
- **审批需要打开的 DSH turn。** 流水线请求审批的工具会阻塞在 `ctx.approval.request` 上，而这需要绑定会话中存在打开的 turn；只在没有 turn 打开时暴露 MCP 的 operator 必须自行保持 turn 打开。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>

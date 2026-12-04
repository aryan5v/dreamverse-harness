# Agent Note: MCP host 把工具延后到 find_tools 与 call_tool 之后

Status: implemented

[English](2026-12-03-deferred-mcp-tool-exposure.md) | 中文

## 问题

外部 harness（Claude Code、Codex、OpenCode）以 operator 身份运行 DreamVerse 会话，并通过 [`dsh-mcp-host`](../../../../packages/mcp/mcp-host/README.zh.md) 的一个 loopback MCP 授权访问 DreamVerse 工具。该授权列出每个允许的工具，因此每次 harness 请求的 `tools/list` 都携带 70 个工具定义，共 74,539 个字符，约 18,600 token，排在 harness 自身的系统提示和会话内容之前。这些工具大多只服务于某一个工作流步骤（时间线编辑、参考名词、harness 运维），但每一轮都要为全部工具付出代价，这压缩了可用上下文，并降低了工具选择质量。

## 决策

[`McpHostOpenOptions.direct`](../../../../packages/mcp/mcp-host/src/types.ts) 是可选谓词。授权带有它时，`tools/list` 包含它接受的允许工具以及两个网关工具，其余每个允许的工具都被延后。`find_tools` 按名称和描述中的词搜索延后工具（至多 `findToolsLimit` 条匹配，这是经校验的 host 配置字段），并以完整描述和输入 schema 描述指定的工具；它的描述携带按下划线前缀分组的延后工具纯名称目录。`call_tool` 以与直接调用相同的允许检查、`ctx.tools.execute` 流水线、审批和结果转换运行所指定的工具。延后只改变列举；只有 `allow` 决定授权可以调用什么。没有 `direct` 时，列举不变。

[`dsh-operator-external`](../../../../packages/external/operator-external/README.zh.md) 通过两个经校验的配置字段掌握这一选择：`toolExposure`（默认 `deferred`，或 `all`）与 `directTools`（默认为空）。授权过滤条件之外的 `directTools` 条目会使插件加载失败。DreamVerse bundle 行设置导演技能与单个镜头渲染循环所用的 16 个工具，使列举降到 19,121 个字符，约 4,800 token。

延后调用以网关名称到达 operator，因此记录的 `tool/call` 会写成 `call_tool`，而以工具名为键的 DreamVerse 工具卡片将无法渲染。为此，每个 provider 在指向授权服务器的 `tool-call` 事件上设置 `mcpTool`（Claude Code 的 `mcp__<server>__<tool>`、Codex 条目的 `server` 与 `tool`、OpenCode 的 `<server>_<tool>`），operator 记录部署工具：裸的 `mcpTool`，或者对 `call_tool` 记录其所指定的工具及该工具自身的参数。harness 自己的工具名保留在结果的 `meta.harnessTool` 中，因此日志仍记录 harness 模型实际调用了什么。

## 备选方案

**依赖各 harness 的原生工具搜索。** Claude Code 2.1.263 可以把 MCP 工具延后到内置工具搜索之后（`ENABLE_TOOL_SEARCH`），但仅对 Anthropic 第一方主机生效，且在默认的 `auto` 模式下只在超过上下文窗口 10% 时生效，而本列举恰好略低于该值。Codex 与 OpenCode provider 没有提供这样的设置。host 层网关对每个 MCP 客户端都一样有效，并让核心集合由部署控制。

**缩短工具描述。** 最大的定义承载了工具被使用时所需的模型选择、提示和参数指导。删减它们会在每次调用时损失质量，只为在从不调用它们的轮次中节省上下文。

**按会话收窄 `allow` 过滤条件。** 移除工具会使其不可达；agent 将无法完成需要时间线或参考工具的工作流。延后让每个工具都保持可达，只多一次往返。

**把延后工具暴露为 MCP 资源。** harness 对资源的支持参差不齐，而且读取资源并不运行工具，仍需要第二种机制来调用它。

**原样记录网关调用。** 以包装输入记录 `call_tool` 能保留 harness 的确切调用，但会破坏每张 DreamVerse 卡片，并把一个工具的历史拆到两个名称下。记录部署工具并在 `meta.harnessTool` 中保留 harness 名称，可以同时保留两项事实。

## 后果

使用 bundle 的集合时，harness 每次请求的工具定义从 18,600 token 降到约 4,800 token。一个延后工具在会话中首次调用前需要一次 `find_tools` 往返，之后其 schema 留在上下文中。直接集合是一项需要跟随技能的部署选择：导演技能开始使用的工具应加入 `directTools`。对于带延后工具的授权，名为 `find_tools` 或 `call_tool` 的会话工具会使列举失败。provider 侧的 `mcpTool` 映射依赖各 harness 的 MCP 工具命名；以不同方式重命名工具的 harness 在其 provider 完成映射之前会记录自己的名称。[`packages/bundle/dv/tests/mcp-exposure.spec.ts`](../../../../packages/bundle/dv/tests/mcp-exposure.spec.ts) 针对真实组合固定所配置的集合、网关定义和大小上限。

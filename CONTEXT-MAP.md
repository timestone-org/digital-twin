# 上下文地图

按改动范围打开下表中的 `CONTEXT.md`，核对术语、边界与不变量。同一服务的运行角色共用一份词表。跨上下文变更契约时，先改文档，再改代码。

| 上下文与词表 | 主要职责 |
|---|---|
| [认证与授权 · auth-server](server/services/auth-server/CONTEXT.md) | 账号、角色、权限、API 密钥与边缘鉴权 |
| [业务平台 · platform-server](server/services/platform-server/CONTEXT.md) | 空调预测、采集配置、大屏、素材、台账、报告、建模、模型目录与平台 MCP |
| [采集运行时 · collector-server](server/services/collector-server/CONTEXT.md) | 连接现场数据源，执行采集计划，写入快照与历史归档 |
| [OPC UA 服务端 · opcua-server](server/services/opcua-server/CONTEXT.md) | 向上位系统提供实例、地址空间与 `opc.tcp` 端点 |
| [实时通道 · realtime-hub](server/services/realtime-hub/CONTEXT.md) | WebSocket 连接、订阅授权与消息分发 |
| [AI 助手 · ai-assistant](server/services/ai-assistant/CONTEXT.md) | 工作面技能、对话与工具调用、工作流提案 |
| [知识库 · knowledge-server](server/services/knowledge-server/CONTEXT.md) | 来源同步、文档摄取、检索、知识库对话与语音 |
| [层级图 · hierarchy-server](server/services/hierarchy-server/CONTEXT.md) | 计量层级图项目、校验与版本管理 |
| [前端 · web](web/CONTEXT.md) | 应用壳、页面、共享组件、画布编辑与运行态渲染 |

共享层与网关不单设词表。实现入口见[基础设施](server/lib/README.md)、[时序数据](server/domain/timeseries/README.md)、[采集协议](server/domain/collectwire/README.md)、[模型与对话](server/domain/llmcore/README.md)和[边缘网关](docker/README.md)。

[上下文预检](docs/agents/domain.md#上下文预检) · [架构决策](docs/adr/README.md) · [服务拓扑与通信](docs/ARCHITECTURE_MICROSERVICES.md) · [专题文档导航](docs/README.md)

# 文档导航

## 部署和开发

- 启动应用和准备开发环境。 [快速开始](../README.md#快速开始) · [本地开发与验证](../README.md#本地开发与验证)
- 配置服务、存储、迁移和升级。 [Docker 部署指南](../docker/README.md) · [Windows 部署手册](DEPLOY_WINDOWS_NSSM.md)
- 配置 Codex 项目指令。 [Codex 项目配置](CODEX_SETUP.md)
- 提交改动、评审和验证。 [贡献指南](../CONTRIBUTING.md) · [工程协作](agents/engineering-workflow.md) · [CI 闸门地图](agents/ci-gates.md)
- 配置前端环境、页面布局和嵌入。 [Web 说明](../web/README.md) · [前端组件目录](../web/packages/ui/README.md)

## 架构和工程规范

- 服务拓扑、数据所有权和通信边界。 [服务架构](ARCHITECTURE_MICROSERVICES.md)
- 领域术语和不变量。 [上下文地图](../CONTEXT-MAP.md)
- 系统级架构决策和各上下文决策目录。 [架构决策索引](adr/README.md)
- 项目结构、编码、测试和运行要求。 [工程规范](agents/) · [API 契约](agents/api-contract.md)

## 业务设计和接口

| 主题 | 文档 |
| --- | --- |
| 采集与归档 | [采集设计](COLLECT_DESIGN.md) · [HTTP 采集](HTTP_COLLECT_GUIDE.md) · [PLC 只读采集](PLC_COLLECTION.md) |
| 大屏与孪生 | [大屏设计](DASHBOARD_DESIGN.md) · [跨屏跳转](DASHBOARD_NAV_DESIGN.md) · [2D 孪生](MODULE_TWIN_2D_DESIGN.md) · [3D 孪生配置](TWIN_CONFIGURATION_DESIGN.md) · [层级图](HIERARCHY_DESIGN.md) |
| 台账与报告 | [数据集设计](DATASET_DESIGN.md) · [空调数据](AC_DATA_DESIGN.md) · [报告模板与自动生成](REPORT_TEMPLATE_DESIGN.md) |
| 分析建模 | [建模设计](MODELING_DESIGN.md) · [第三方全流程接入](MODELING_THIRD_PARTY_API.md) · [部署模型调用](MODELING_INFERENCE_API.md) · [建模管理与命令恢复](MODELING_MANAGEMENT_API.md) |
| AI 助手 | [助手设计](AI_ASSISTANT_DESIGN.md) · [技能与上下文工程](AI_ASSISTANT_SKILLS.md) · [工作流助手决策](adr/0067-工作流助手生成可校验的画布提案.md) |
| 知识库 | [知识库完整说明](KNOWLEDGE_BASE_GUIDE.md) · [知识库设计](KNOWLEDGE_BASE_DESIGN.md) · [知识库对话](KNOWLEDGE_CHAT_DESIGN.md) |

## 阶段规划与验证记录

- AI 助手的阶段规划。 [V2](AI_ASSISTANT_V2_PLAN.md) · [V3](AI_ASSISTANT_V3_PLAN.md) · [V4](AI_ASSISTANT_V4_PLAN.md)
- 知识库效果专项的实施计划与实测数据。 [知识库效果专项](KNOWLEDGE_QUALITY_PLAN.md)
- 验收证据、技术调研与界面原型。 [验证记录](validation/) · [调研记录](research/) · [原型](prototypes/)

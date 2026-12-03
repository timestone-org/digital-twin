# 上下文地图

本仓分成若干**上下文**，每个上下文有自己的 `CONTEXT.md`（通用语言、边界、不变量）。
跨上下文的契约变更**先改文档、再改代码**。

AI 助手与三个画布工作面共用的绑定清单采用按实体、槽位、关键词过滤及有界续读；
读取契约见 [工具结果的按需读取](docs/AI_ASSISTANT_DESIGN.md#工具结果的按需读取)。

| 上下文 | 位置 | `CONTEXT.md` | 状态 |
|---|---|---|---|
| 后端基础设施 | `server/lib/` | `server/lib/README.md` | 已建 |
| 领域共享包 | `server/domain/` | 各包 `README.md`（`timeseries` / `collectwire` / `llmcore`） | 已建 |
| 认证与授权 | `server/services/auth-server/` | [`server/services/auth-server/CONTEXT.md`](server/services/auth-server/CONTEXT.md) | 已建 |
| 业务平台 | `server/services/platform-server/` | [`server/services/platform-server/CONTEXT.md`](server/services/platform-server/CONTEXT.md) | 已建（`api`：空调台账、大屏组态、采集配置、分析建模与报告管理。`worker`：台账任务、分析建模训练、报告生成与模型素材压缩。`publisher`：大屏与采集配置页的实时发布） |
| 采集运行时 | `server/services/collector-server/` | [`server/services/collector-server/CONTEXT.md`](server/services/collector-server/CONTEXT.md) | 已建（OPC UA、只读 Modbus TCP 与 HTTP JSON 驱动，采集运行时和归档管道） |
| OPC UA 服务端 | `server/services/opcua-server/` | [`server/services/opcua-server/CONTEXT.md`](server/services/opcua-server/CONTEXT.md) | 已建 |
| 实时通道 | `server/services/realtime-hub/` | [`server/services/realtime-hub/CONTEXT.md`](server/services/realtime-hub/CONTEXT.md) | 已建 |
| AI 助手 | `server/services/ai-assistant/` | [`server/services/ai-assistant/CONTEXT.md`](server/services/ai-assistant/CONTEXT.md) | 已建 |
| 知识库 | `server/services/knowledge-server/` | [`server/services/knowledge-server/CONTEXT.md`](server/services/knowledge-server/CONTEXT.md) | 已建（`api` 角色：库/来源/文档/检索/对话/语音；`worker` 角色：摄取管线） |
| 层级图 | `server/services/hierarchy-server/` | [`server/services/hierarchy-server/CONTEXT.md`](server/services/hierarchy-server/CONTEXT.md) | 已建（可选安装） |
| 前端 | `web/` | [`web/CONTEXT.md`](web/CONTEXT.md) | 已建 |
| 边缘网关 | `docker/nginx/` | 见 `docker/README.md` | 已建 |

## 全局约定

- 服务划分与部署形态：[`docs/ARCHITECTURE_MICROSERVICES.md`](docs/ARCHITECTURE_MICROSERVICES.md)
- 数据采集与归档：[`docs/COLLECT_DESIGN.md`](docs/COLLECT_DESIGN.md)
- 大屏组态与实时：[`docs/DASHBOARD_DESIGN.md`](docs/DASHBOARD_DESIGN.md)
- 跨大屏跳转：[`docs/DASHBOARD_NAV_DESIGN.md`](docs/DASHBOARD_NAV_DESIGN.md)
- 孪生部件交互：[`docs/TWIN_PART_INTERACTION_DESIGN.md`](docs/TWIN_PART_INTERACTION_DESIGN.md)
- AI 助手：[`docs/AI_ASSISTANT_DESIGN.md`](docs/AI_ASSISTANT_DESIGN.md)
- 报告模板与自动生成：[`docs/REPORT_TEMPLATE_DESIGN.md`](docs/REPORT_TEMPLATE_DESIGN.md)
- 分析建模：[`docs/MODELING_DESIGN.md`](docs/MODELING_DESIGN.md)
- 知识库与 AgenticRAG：[`docs/KNOWLEDGE_BASE_GUIDE.md`](docs/KNOWLEDGE_BASE_GUIDE.md)（通读说明：项目坐标 → 四条主流程 → 数据与接口 → 部署运维 → 故障速查）、[`docs/KNOWLEDGE_BASE_DESIGN.md`](docs/KNOWLEDGE_BASE_DESIGN.md)（设计决策）、[`docs/KNOWLEDGE_CHAT_DESIGN.md`](docs/KNOWLEDGE_CHAT_DESIGN.md)（对话页）
- 预测下发与每日增量：[`docs/AC_PUBLISH_DESIGN.md`](docs/AC_PUBLISH_DESIGN.md)
- 对外接口口径：[`docs/agents/api-contract.md`](docs/agents/api-contract.md)
- 各语言的结构、风格、注释、测试规范：[`docs/agents/`](docs/agents/)
- 架构决策：[`docs/adr/`](docs/adr/)

## 建设进度

按 [ARCHITECTURE §8](docs/ARCHITECTURE_MICROSERVICES.md#8-建设顺序) 的顺序：

1. ✅ `server/` workspace 骨架（`lib` 的配置、日志、异常、响应、DB、缓存、限流、令牌）
2. ✅ `auth-server` + `edge-gateway`（匿名被拒 / 带令牌放行 / 权限不足被拒 三条路径已跑通）
3. ✅ `opcua-server`（对上位系统暴露 opc.tcp 端点，纯人造数据）
4. ✅ `realtime-hub` + `platform-publisher`（开放主题命名空间、订阅授权由推送方登记；
   发布器租约单活、活跃集由 hub 的订阅关系推导、快照批推、主题登记周期对账）
5. ✅ `platform-server` 的 `api` 角色（`apps/hvac`：空调台账、车间房间空间配置，
   以及直读现场 EMS 库的空调数据面——数据集目录、数据源绑定、达标范围、
   原始数据表格与聚合序列；`apps/dashboard`：大屏组态的配置面；
   `apps/collect`：数据源与点位配置、采集计划下发、命令总线发起端、点位历史读侧）
6. 🟡 `collector-server`（OPC UA、只读 Modbus TCP 与 HTTP JSON 驱动、单活与计划、命令总线、
   归档管道已建；HTTP 已由本地接口与真实 Redis/Timescale 验证，Modbus TCP **尚未接过真实 PLC**）
7. ✅ `platform-worker` 负责台账任务、分析建模训练、报告生成与模型素材压缩。
   按点位归档保留期的夜间清理尚未实现，见[采集设计 §6](docs/COLLECT_DESIGN.md#6-归档表)。
8. 🟡 `ai-assistant` 按工作面加载技能，由服务端和浏览器工具协作。工作流助手提供建议接口，
   并可读取逐算子运行反馈。2026-11-02 已在隔离环境用真实模型验证上下文压缩与浏览器流式对话。
   见[运行时验收记录](docs/validation/2026-11-02-assistant-real-runtime.md)。
9. ✅ `knowledge-server`（知识库：可插拔的知识来源与解析、摄取管线、混合检索与
   AgenticRAG 编排、知识库对话与语音输入。已部署跑通，见
   [`docs/KNOWLEDGE_BASE_GUIDE.md`](docs/KNOWLEDGE_BASE_GUIDE.md)）

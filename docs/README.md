# 文档导航

首次运行从[快速开始](../README.md#快速开始)进入。排查已有环境时先确认部署版本和编排，再查对应版本的契约、配置与操作说明。研究、原型和验收记录只代表各自的范围。

## 部署和开发

| 任务 | 入口 |
|---|---|
| 部署与升级 | [Docker](../docker/README.md) · [Windows 单机](DEPLOY_WINDOWS_NSSM.md) · [镜像构建](agents/docker-build.md) |
| 开发与验证 | [本地环境](../README.md#本地开发与验证) · [Web 与嵌入](../web/README.md) · [组件目录](../web/packages/ui/README.md) · [浏览器验收](../web/e2e/README.md) |
| 架构和权限 | [服务、角色与数据属主](ARCHITECTURE_MICROSERVICES.md) · [上下文地图](../CONTEXT-MAP.md) · [架构决策与替代关系](adr/README.md) · [认证与授权](AUTHORIZATION_DESIGN.md) |
| 工程协作 | [贡献指南](../CONTRIBUTING.md) · [工程规范](agents/) · [提交与评审](agents/engineering-workflow.md) · [CI 检查](agents/ci-gates.md) · [Codex 配置](CODEX_SETUP.md) |
| 接口核对 | [API 约定](agents/api-contract.md) · [平台 OpenAPI](../server/services/platform-server/openapi.json) · [认证 OpenAPI](../server/services/auth-server/openapi.json) · [各服务目录](../server/services/) |
| 外部 Agent | [平台 MCP 接入、预览与写入](PLATFORM_MCP.md) · [平台作为服务端](adr/0068-外部Agent通过平台MCP操作配置面.md) · [内置助手调用外部 MCP](adr/0031-MCP工具只接HTTP传输且默认只读.md) |

## 业务使用与设计

| 任务 | 入口 |
|---|---|
| 接入现场数据 | [采集与归档](COLLECT_DESIGN.md) · [HTTP JSON](HTTP_COLLECT_GUIDE.md) · [只读 Modbus TCP](PLC_COLLECTION.md) · [对上位机提供 OPC UA](../server/services/opcua-server/README.md) |
| 配置空调数据 | [原始数据与季节范围](AC_DATA_DESIGN.md) · [上线核对](AC_DATA_LANDING.md) · [开机事件](AC_STARTUP_DESIGN.md) |
| 预测与发布 | [工作台](AC_MODEL_UI_DESIGN.md) · [房间绑定工作流](AC_MODEL_DESIGN.md) · [OPC UA 发布与每日增量](AC_PUBLISH_DESIGN.md) |
| 台账与报告 | [台账、公式及取数](DATASET_DESIGN.md) · [报告模板、业务 API 与生成](REPORT_TEMPLATE_DESIGN.md) |
| 分析建模 | [工作流与模板指南](MODELING_TEMPLATE_GUIDE.md) · [建模设计](MODELING_DESIGN.md) · [算子结果](MODELING_RESULT_VIEW_DESIGN.md#现行配置与结果面约束) · [光伏示例](../examples/photovoltaic-demo/README.md) |
| 第三方模型接入 | [只调用已部署模型](MODELING_INFERENCE_API.md) · [创建、训练和发布](MODELING_THIRD_PARTY_API.md) · [命令恢复与换版](MODELING_MANAGEMENT_API.md) |
| 大屏与孪生 | [大屏组态与实时](DASHBOARD_DESIGN.md) · [跨屏跳转](DASHBOARD_NAV_DESIGN.md) · [2D 孪生](MODULE_TWIN_2D_DESIGN.md) · [独立层级图](HIERARCHY_DESIGN.md) |
| 3D 场景 | [孪生配置](TWIN_CONFIGURATION_DESIGN.md) · [部件交互](TWIN_PART_INTERACTION_DESIGN.md) · [信息牌](TWIN_PANEL_RENDERING.md) · [模型压缩](MODEL_COMPRESSION_DESIGN.md) · [特效插件规范](EFFECT_PLUGIN_SPEC.md) |
| AI 助手 | [统一服务和验收](AI_SERVICE_CONSOLIDATION_PLAN.md) · [工作面与工具](AI_ASSISTANT_DESIGN.md) · [技能与上下文](AI_ASSISTANT_SKILLS.md) · [结构化提问](AI_ASSISTANT_ASK_DESIGN.md) · [工作流助手](adr/0067-工作流助手生成可校验的画布提案.md) |
| 知识库 | [使用与运维](KNOWLEDGE_BASE_GUIDE.md) · [摄取与检索](KNOWLEDGE_BASE_DESIGN.md) · [对话](KNOWLEDGE_CHAT_DESIGN.md) · [技能](KNOWLEDGE_SKILLS.md) · [实时点位](KNOWLEDGE_LIVE_DATA_DESIGN.md) · [吉祥物](KNOWLEDGE_MASCOT_DESIGN.md) |

## 大屏模块

模块标识、字段、默认尺寸和绑定槽查[前端清单](../web/packages/modules/src/modules/)与[服务端导出目录](../server/services/platform-server/src/platform_server/apps/dashboard/module_types.json)。设计说明保留选型依据，早期字段数量和分期估算仅供追溯。

- 控件与布局可查[按钮](MODULE_ACTION_BUTTON_DESIGN.md)、[页签栏](MODULE_NAV_TABS_DESIGN.md)、[基础模块与宿主行为](DASHBOARD_DESIGN.md)。
- 指标与明细可查[信息卡片、列表、信息流与仪表](MODULE_INFO_CARD_DESIGN.md)、[可组合卡片](MODULE_DATA_CARD_DESIGN.md)、[表格](MODULE_DATA_TABLE_DESIGN.md)。
- 图表可查[序列取数](DASHBOARD_CHART_MODULES_DESIGN.md)、[趋势曲线](MODULE_TREND_CHART_DESIGN.md)、[对比柱图](MODULE_BAR_CHART_DESIGN.md)、[类目组合](MODULE_CATEGORY_COMBO_CHART_DESIGN.md)、[构成环图](MODULE_PIE_CHART_DESIGN.md)、[多维雷达](MODULE_RADAR_CHART_DESIGN.md)、[日历热力](MODULE_CALENDAR_HEAT_DESIGN.md)。
- 特定场景可查[地图与报告展示](MODULE_GREEN_PRODUCTION_MIGRATION.md)、[风向罗盘与时钟](MODULE_WIND_COMPASS_DESIGN.md)。

## 设计沿革、方案与验证

| 类型 | 资料与使用范围 |
|---|---|
| 早期设计与实验 | [建模平台化与批量预测设计](MODELING_PLATFORM_DESIGN.md) · [知识库效果专项](KNOWLEDGE_QUALITY_PLAN.md)。保留实现取舍和测量条件 |
| 候选方案 | [多步时序预测方案](MODELING_TIMESERIES_FORECAST_PLAN.md)。候选资源和字段不能作为已发布接口调用 |
| 空调历史核验 | [专用管线审计](HVAC_MODEL_AUDIT_20261022.md) · [房间预测回放](HVAC_ROOM_PREDICTION_REVIEW.md)。当前版本采用房间绑定工作流 |
| 建模历史验收 | [模板建模](MODELING_TEMPLATE_ACCEPTANCE.md) · [管理接口](MODELING_MANAGEMENT_VALIDATION_20261030.md)。当前鉴权见[账号 API 密钥](adr/0062-模型调用统一使用账号API密钥.md) |
| 证据与探索 | [按日期的验证记录](validation/) · [调研](research/) · [画布原型](prototypes/)。验收结论仅适用于记录中的版本、数据和环境 |

## 维护时如何处理冲突

1. 检查文档适用版本、服务和角色。长期决策先看 ADR 的状态及替代关系，术语和不变量按所属上下文核对。
2. HTTP 字段与方法对照已提交的 OpenAPI 和路由。内部请求、WebSocket、权限和异步任务还要核对实现与契约测试。部署参数对照实际编排、配置类和环境模板。
3. 发现实现偏离已接受的决策时标明差异，按[领域文档规范](agents/domain.md)处理。旧方案保留有用的理由与证据，已过期的操作清单改为现行入口，任务进度交给 issue 和 PR。

# 通过平台 MCP 操作数字孪生全系统配置面

在支持 Streamable HTTP 的 MCP 客户端中添加远程服务器。地址为 `https://<你的网关>/api/v1/platform/mcp`，认证选择 Bearer Token，填入现有账号 API Key。平台「API 密钥」签发时只显示一次明文。给只读账号签发的密钥可查看其有权读取的内容，各业务域与同网关下的 OPC UA、层级图、知识库、AI 助手均沿用目标接口的边缘闸 1 与服务闸 2 权限。吊销、到期或停用账号会影响后续请求。

例如，支持以下 TOML 配置的客户端可从本地环境变量读取密钥。

```toml
[mcp_servers.digitaltwin]
url = "https://<你的网关>/api/v1/platform/mcp"
bearer_token_env_var = "DIGITALTWIN_API_KEY"
```

客户端先完成 `initialize`，再用 `tools/list` 读取五个常驻工具。服务支持 `2025-03-26`、`2025-06-18`、`2025-11-25` 三版协议，返回 JSON，跨请求无需会话粘滞，单条 JSON-RPC 请求上限 8 MiB（兼容 5 MiB `.dtefx.zip` 插件包 Base64 导入）。服务面向原生 Agent 客户端，带浏览器 `Origin` 的请求会被拒绝。

| 常驻工具 | 使用时机 |
| --- | --- |
| `platform_discover` | 空参数列全部 16 个功能组（含同网关 `opcua` / `hierarchy` / `knowledge` / `assistant`）、14 份专题手册、5 个工具、同网关服务在线态与当前账号摘要；传 `group`（含 `modules` / `tools` / `topics`）或 `search` 找操作、模块、工具与专题 |
| `platform_describe` | 四选一：`topic="tools"` 查全部 5 个工具用法，`topic="caller"` 查当前账号身份与完整权限码清单（另有 `collection` / `ledger` / `equipment` / `modeling` / `reports` / `dashboard_appearance` / `model_effects` / `bindings` / `opcua` / `hierarchy` / `knowledge` / `workflows`）；`operation` 查入参、权限组、前置 `usageGuide` 与恢复策略（`include_output: true` 带出参）；`module_type` 查完整模块手册与槽位下标规则；`node_id` 查节点当前值、绑定与实时 `resolvedBindingRows`。`section` 分段，`field` 查嵌套字段 |
| `platform_read` | 按操作名传 `path`、`query`、`body` 读取业务状态或执行无副作用预检/探针/试算/检索/推理（如 `modeling.find_command` 需顶层传 `idempotency_key`）。模块列表仅返回摘要，大屏结构可用 `view="outline"` 过滤 |
| `platform_write` | 用相同参数结构创建、修改、删除、发布、启停或启动异步任务（不含只读大纲参数）。详情标明 `idempotencyKey: "required"` 时，在工具参数顶层提供稳定的 `idempotency_key` |
| `dashboard_preview` | 传 `dashboard_id` 与可选 `viewport`（`720p` / `1080p` / `4k` / `design`）渲染 PNG；支持未发布草稿、`changes` 局部预演或 `candidate` 全量候选预演、`sample_values` 模拟点位样本、`interactions` 隔离只读交互验证、`twin3d` 受控测试模型镜头预览、`compare_snapshot_id` + `fixed_clock_iso` 视觉回归对比、`focus_node_id` 区域裁切、`diagnostics` 视觉诊断与 `probe_bindings` 绑定样本核对，并在响应中显式标注 `document_source` 与 `base_version` |

所有 5 个常驻工具的 `inputSchema` 每个参数均自带中文 `description`，且 Agent 可随时通过 `platform_describe({"topic":"tools"})` 与 `platform_describe({"topic":"caller"})` 获取完整用法、权限自检、参数语法、错误恢复和能力边界，无需依赖外部静态文档。

## 16 个业务功能组与 14 份自包含专题手册

以下 16 个功能组（12 个平台域 + 4 个同网关跨服务域，后者按实际部署自动探测接入）均可通过 `platform_discover(group="...")` 浏览，操作名直接交给 `platform_describe`。资源 ID、点位身份、模块槽名和版本号均取自前一步的实际结果。

| 功能组 | 覆盖能力与典型操作 |
| --- | --- |
| `collection` | OPC UA / Modbus TCP / 西门子 S7 / HTTP 数据源管理、OPC UA TLS 服务端证书发现与客户端证书管理、测试连接、分页浏览地址、建点/CSV 批量导入/批量删点、语义搜点与向量索引状态/重建（`read_point_embeddings` / `rebuild_point_embeddings`）、点位历史与分桶聚合 |
| `ledger` | 台账与列管理（`aggregate`/`manual` 与 8 种聚合口径）、列排序、公式校验与试算（`{col}` / `{table.col}` / `@code()` / `PREV` / 时间窗 / `PREDICT`）、记录录入与编辑、人工修正（`put_overrides` / `delete_overrides` / `clear_overrides`）、历史回填、公式重算、单表与多表批量最新值（`read_latest` / `read_batch_latest`）、序列、公共公式库管理 |
| `equipment` | 车间/房间/空调台账与批量改派、外部 EMS 视图绑定、达标范围与两季达标策略、原始数据与房间实时读数、开机与关机事件批次/抽取/人工排除、历史开/关机预测补全与误差对比摘要、空调预测模型/试算/停机失标/开机推荐/自学习/工作流绑定/OPC UA 预测下发 |
| `projects` | 大屏项目、项目主题与大屏模板管理、模板实例化 |
| `design` | 模块清单、大屏元数据与外观（`theme_json` / `chrome_json`）、缩略图、节点 CRUD、整树替换、局部节点编辑与回执、画布排版/克隆/配置行增删（`arrange_nodes` / `clone_nodes` / `mutate_config_rows`）、2D 内部图元对齐/样式治理/端口管道布线（`align_twin2d_prims` / `manage_twin2d_styles` / `manage_twin2d_pipes`）、3D 实体局部查询/编辑与语义诊断（`inspect_twin3d` / `manage_twin3d_entities`）、隔离分步交互验证（`verify_interactions`）、授权只读实时运行态检查（`inspect_live_runtime`）、候选修改预检（`check_candidate`）、全屏数据质量与显示值对照（`inspect_data_quality`）、可恢复版本快照/语义对比与回滚（`list_snapshots` / `create_snapshot` / `read_snapshot` / `compare_snapshots` / `restore_snapshot`）、受控限时浏览器草稿桥接（`open_draft_bridge` / `sync_draft_bridge` / `read_draft_bridge` / `revoke_draft_bridge`）、大纲过滤、复制与导入导出 |
| `bindings` | 节点数据槽绑定（实时点位 `opcua`、静态 `static`、派生 `computed`、历史序列 `archive`、台账 `dataset` 与线性变换 `transform_json`）、按稳定身份批量绑点预演（`plan_bindings`）与原子提交（`apply_bindings`）。**`detail_json` 线上契约一律使用 snake_case**（`node_key` / `dataset_key` / `range.last_window` / `from_ms` / `to_ms`） |
| `assets` | 图片、图标与 3D 模型素材检索、分类、直传凭证与确认、重命名、重压压缩档、替换内容与删除 |
| `effects` | **三维模型特效与插件治理**：全局特效插件库查询（含 `configSchema`、变量模板、预设与引用列表 `list_plugin_references`）、封面更新、导入 `.dtefx.zip` 插件包、发布/弃用/停用/删除版本与删除插件；三维模型素材下的 v1 声明式 / v2 多插件组合特效方案 CRUD 与定义正文读取 |
| `modeling` | 算子目录（`config_schema` 与端口契约）、能管 BDM 取数目录、内置与自定义模板、工作流与文件夹（`format_version` `1.0` / `1.1` observations）、导入导出、定时训练规则、运行监控/取消/部署/删除、模型版本/归档/恢复/注册台账公式、模型实例、对外部署与换版/回滚、模型公式绑定、开放预测/异常检测/规则计算、持久建模命令回执查询（`modeling.find_command` / `modeling.get_command`） |
| `reports` | 报告模板 CRUD（台账 / `collect_sources` 采集实时与归档 / `api_sources` 第三方接口）、在线 HTTP 连接管理（`list/create/update/delete_api_connection`）与配置期一键字段探针（`probe_api_source`）、校验、试算预览（`preview_template`）、Word 模板直传导入、生成任务、最新成功报告摘要（`read_latest_render`）、定时规则与运行设置 |
| `publication` | 大屏配置自检（`validate_dashboard`）、公开分享发布、发布状态核对与撤回 |
| `runtime_params` | 大屏、采集/归档、采集实时推送、台账采集、空调预测、分析建模、报告定时 7 组在线运行参数的查看、修改与恢复默认 |
| `opcua` | **同网关 OPC UA 服务端**：实例 CRUD 与端口池、启停/重启、地址空间节点 CRUD、读值与受 `opcua:operate` 保护的写值、上位机凭据与 X509 信任证书、在线会话与推送运行参数（可直接承接 `equipment.put_publication` 预测下发） |
| `hierarchy` | **同网关计量层级图**：能力查询、层级图项目 CRUD、乐观版本保存（`revision`）、历史版本查询与恢复 |
| `knowledge` | **同网关知识库**：能力查询、知识库 CRUD（`retrieval_strategy` 可选 `naive` / `hybrid` / `agentic`）、文档三步直传与重解析、平台来源试读/绑定/同步（`kind="platform"` + `PlatformSourceConfig`）、整库重嵌预览/启动/取消、语义检索 `:search`、带引用问答 `:ask`、文档块窗口读取、对话会话与运行参数 |
| `assistant` | **同网关 AI 助手**：能力查询、附件文本解析、建模工作流智能提案（`generate_workflow_proposal`）、历史会话只读查询与运行参数 |

以下 14 份自包含专题手册均可通过 `platform_describe({"topic": "<专题名>"})` 按需读取，覆盖全部工具参数、配置子结构与端到端编排蓝图：

| 专题名 | 核心配置信息 |
| --- | --- |
| `tools` | 5 个常驻工具完整参数、`field` 路径与 `outline` 语法、`patch_config` 限制、返回信封、错误恢复策略与高危排除边界 |
| `caller` | 当前调用账号身份、全部已授予权限码、16 个分组权限匹配与各跨服务实时在线态 |
| `collection` | OPC UA / Modbus TCP / 西门子 S7 / HTTP 的 `options_json`（字符串键值）与寻址语法、TLS 证书、CSV 导入与语义向量索引 |
| `ledger` | 台账 `aggregate`/`manual`、8 种聚合口径、完整公式语法（同行/跨表/公式库/`PREV`/时间窗/模型公式）、人工修正与回填重算 |
| `equipment` | 车间/房间/空调台账、外部 EMS 视图与 19 指标、两季达标策略、开关机事件批次/排除/历史预测补全、5 分钟趋势约束与 OPC UA 下发 |
| `modeling` | 算子 `config_schema`、PipelineGraph `1.0` / `1.1`（`observations`）、能管 BDM、模板实例、开放推理三端点、自动换版与持久命令回执 |
| `reports` | 报告 `doc_json` 节点与 `metricRef`/`condText` 精确 `attrs.expr`、`DataNodeSpec`、采集/在线 API 来源与探针、期变量、图片嵌入与 Word 导入 |
| `dashboard_appearance` | 项目品牌与主题、大屏主题与画布背景特效、全屏与单卡片 `__cardStyle` 外观特效与联动规则 |
| `model_effects` | 特效插件库与 `.dtefx.zip` 规范、v1/v2 模型特效方案、`twin-view` 9 个槽位下标规则、场景特效、部件脉冲、能量流与素材直传 |
| `bindings` | 五种绑定来源（`opcua`/`static`/`computed`/`archive`/`dataset`）snake_case 线形契约、`transform_json` 与 15 个可绑定模块槽位速查 |
| `opcua` | OPC UA 服务端实例与端口池、热生效/待重启档位、NodeId 与 7 种数据类型、读/写值、上位机凭据与 X509 信任证书 |
| `hierarchy` | 计量层级图项目、图文档（`meter`/`junction`/`edge` 无环约束）、乐观版本 `revision` 保存与历史恢复 |
| `knowledge` | 知识库策略、文档三步直传、平台来源 `PlatformSourceConfig`、整库重嵌、检索问答、AI 助手工作流提案与 16 秒网关预算说明 |
| `workflows` | 面向全系统六大业务链路的端到端编排蓝图与全部专题索引 |

> 注：经 MCP 转发的单次网关业务调用受 16 秒超时预算约束；无 AI 编排部署（`disable-ai.conf`）下，`knowledge` / `assistant` 自动标记为 `unavailable`，`collection.read_point_embeddings` / `rebuild_point_embeddings` 返回 404，可传 `semantic=false` 降级关键词搜点。

## 大屏外观、2D/3D 孪生与三维特效配置

通过 `platform_describe` 的专题手册与模块手册可直接取得与前端同步的完整枚举、预置样式、卡片部件与槽位解析：

1. **页面级与卡片级外观特效**：调用 `platform_describe({"topic": "dashboard_appearance"})`，取得内置主题（`theme_json.__base`，如 `dark-tech`、`cockpit-glass`）、画布背景底纹（`theme_json.__background`：`atlas` / `solid` / `mesh` / `mesh-dots`）、全屏卡片缺省（`chrome_json.card`）与单卡片覆盖（`config_json.__cardStyle`，含边框样式 `glow`/`breathe`/`glass`/`cut`/`bracket`、呼吸描边、四角辉光、毛玻璃模糊、标题脉动、悬停上浮与辉光、面板 3D 斜切与透视、读数字体）以及联动规则（`chrome_json.interactions[]`）Schema。
2. **2D 孪生内置样式与槽位**：调用 `platform_describe({"module_type": "twin-2d-view", "section": "advanced"})`，取得全部 19 种内置节点样式（`twin2dPresets.nodeStyles`，含每个样式的 `effectiveSlots` 有效槽清单）、5 种内置连线样式（`twin2dPresets.edgeStyles`）以及 `twin2d` 完整 JSON Schema。
3. **可组合卡片部件**：调用 `platform_describe({"module_type": "data-card", "section": "advanced"})`，取得全部 8 种内置部件（`cardParts`）及其各自消费的子槽（`value/aux/aux2/ratio/state/extra1..3`）。
4. **三维模型特效与插件编排**：调用 `platform_describe({"topic": "model_effects"})`，按三层结构配置：
   - **插件库**：`effects.list_plugins` → `effects.get_plugin` 读取内置插件（`builtin.airflow`、`builtin.thermal`、`builtin.mechanics`、`builtin.holo-floor`、`builtin.material-theme-xray`）或自定义插件的 `configSchema` 与 `variables`；导入新插件包用 `effects.import_plugin`（Base64 编码 `.dtefx.zip`），发布用 `effects.publish_plugin_version`（需 `effect_plugin:manage` 权限），删前查 `effects.list_plugin_references`。
   - **模型特效方案**：`effects.create_model_effect` 在目标 3D 模型素材下创建 `schemaVersion: 2` 多插件组合方案（也兼容 `schemaVersion: 1` 声明式包），读取现有正文用 `effects.get_model_effect_definition`。
   - **孪生节点与变量绑定**：用 `design.apply_node_edits` 的 `set_config`（注意：`twin` / `twin2d` 子文档不支持 `patch_config` 下钻）或 `design.update_node` 写入 `config_json.twin.model.effect`（`enabled`、`effectId`、`theme`、`xray`、`layerOverrides`、`showControls`、`variables[]`），并按完整 `variables[]` 数组下标 `i`（含 `fixed` 项）为 `mode: "point"` 的项绑定 `modelEffectValues[i].value`。
   - **实时槽位解析**：对任何已创建节点调用 `platform_describe({"node_id": "<节点 UUID>", "section": "bindings"})`，直接读取 `resolvedBindingRows`，精确列出每个 `field_key` 对应的实体名称与当前绑定状态。

例如，分两次调用读取数据卡片的真实配置与可绑定槽：

```json
{"name":"platform_describe","arguments":{"operation":"design.read_module_type"}}
```

```json
{"name":"platform_read","arguments":{"operation":"design.read_module_type","path":{"module_type":"data-card"}}}
```

创建节点时，坐标与大小使用大屏设计坐标系。以下为 `tools/call` 的参数示例：

```json
{
  "name": "platform_write",
  "arguments": {
    "operation": "design.create_node",
    "path": {"dashboard_id": "<上一步返回的 UUID>"},
    "idempotency_key": "<本次创建的唯一键>",
    "body": {
      "module_type": "data-card", "x": 32, "y": 145, "w": 580, "h": 270,
      "config_json": {"title": "出水温度", "cells": [{"label": "主机出水", "unit": "°C"}]}
    }
  }
}
```

## 画面、数据与恢复边界

截图以持有者的权限读取当前大屏，然后把这份文档交给隔离的 Chromium。浏览器使用网关当前部署的前端组件，直接渲染未发布草稿。预览不保存缩略图，不产生公开链接。默认 `1080p`，也接受 `720p`、`4k` 和 `design`（保持画布宽高比，超过 4K 像素边界时等比缩小）。一次可渲染一张屏，每个 API 进程最多同时渲染两张。

画面反映布局、主题、画布背景、卡片外观特效、已保存配置和静态绑定。点位实时流、台账查询、三维模型（含 3D 模型特效）和站外资源不在本版截图中加载。同源素材库图片和图标可读取，单文件上限 16 MiB。核对实时值时另查点位或台账的时间、值与质量。模板中未接入的现场测点可显示空值。

业务调用结果随 MCP 文本内容返回。客户端应先检查 `isError`，再读取 `http_status`、业务错误码、`command_id`（若有）和 `trace_id`。详情中的 `recovery` 逐操作标明真实恢复方式：

- `transactional_receipt`（`design.apply_node_edits`）：UUID 键随大屏事务提交，回包丢失查 `design.read_edit_receipt`。
- `durable_command`（分析建模写操作，见平台 ADR-0009）：回包丢失或遇 `409` 进行中时，用同一 `idempotency_key` 查 `modeling.find_command`，或按返回的 `command_id` 查 `modeling.get_command`。
- `task_receipt`（`reports.start_render` / `reports.import_document`）：同键同参重发返回原任务。
- `cached_receipt`：24 小时内同账号同参数安全重放。
- `version_guarded`（`design.replace_layout`、`reports.update_template`、`reports.update_schedule`、`reports.update_api_connection`、`hierarchy.save_project`、`hierarchy.restore_project`）：带 `expected_version` 或 `revision`，冲突时重读合并。
- `verify_before_retry`：无自动重放保证，丢包先查业务状态。

以下高危、凭据、交互流或原始二进制端点有意保留在 MCP 目录之外：采集现场下发写值（`collect-points:write`）、`/internal/*` 内部面、探针（`/health` / `/ready`）、匿名公开面（`/public-*`）、账号/角色/路由规则与 API 密钥管理面、AI 供应商凭据与 OAuth 登录（`/llm-providers*` / `/llm-purposes*`）、已停用的历史部署密钥（`/api-keys*`）、浏览器 SSE 对话推进（`:advance`）与写确认弹窗，以及原始二进制文件下载/上传（报告 `.docx` 与图片流、训练 CSV 帧流、插件原始文件、OPC UA DER 证书与知识库原件字节）。

## 从模块手册到节点修改

在五个常驻工具内完成以下流程。先调用 `platform_discover`，传 `group="modules"` 列出模块、`group="topics"` 列出专题，或搜“特效”“绑点”“折线图”“右下图”“截图”“OPCUA”“层级图”“知识库”。每个命中项给出下一步调用。

- `platform_describe({"module_type":"category-combo-chart"})` 是完整模块手册。`section` 支持 `fields`、`bindings`、`appearance`、`examples`、`advanced`、`node`。包含坐标尺寸、配置字段及嵌套行、显示条件、缺省值、槽位下标映射规则（`slotIndexRule`）、外观控件、真实示例、槽键（`detail_json` 已对齐线上 snake_case）和运行时事件。
- `platform_describe({"node_id":"<UUID>"})` 依据节点的真实模块附上当前配置、绑定与实时 `resolvedBindingRows`。精准阅读使用 `field="series[0].width"` 或 `field="twin.model.effect"`；`series[].width` 一次读取所有系列的该字段。2D（含 `twin2dPresets`）和 3D 子编辑器的完整文档结构、枚举与引用可在 `advanced` 中读取。内联图片缺省只显示类型、哈希与字节数，`include_assets=true` 可显式读取原值。
- `platform_read` 调用 `design.read_node_outline`，`path` 传大屏 ID。可在工具参数顶层传 `region="bottom-right"`、`module_type` 或 `client_key`。象限按节点中心与祖先坐标估算，区域截图按实际渲染后的 DOM 边界。`design.read_dashboard` 指定 `view="outline"` 使用同一轻量查询。
- `dashboard_preview` 可传 `focus_node_id`、`diagnostics=true`、`sample_values`（`{node_key: 值}` 模拟点位读数）和临时 `changes`。补丁形如 `{"expected_version":21,"edits":[{"node_id":"<UUID>","set_config":{"gridColor":"#218dbb"},"patch_config":{"items[0].trueColor":"var(--state-success)","items[0].falseColor":"var(--state-danger)"},"twin2d_ops":[{"target":"style_prim","style_id":"boiler","prim_id":"p_flow_lbl","patch":{"at":{"top":78}}}]}]}`。基础版本须为实读值。返回候选 PNG、基础版本、字段差异、共享样式受影响设备清单、绑定迁移明细和诊断；不会推进版本。`set_config` 合并指定顶层键（数组整项替换，整体替换 `twin` / `twin2d` 时自动执行防错绑重映射）；`patch_config` 按点分与非负数组下标路径局部修补清单声明的嵌套对象或数组元素（不替换整数组）；`twin2d_ops` 按稳定 ID 局部修改 2D 样式/设备/图元/状态变体/连线/画布而不误伤其余字段。可选 `geometry` 支持位置、尺寸、图层及显隐。
- `design.list_nodes` 可通过 `query` 传 `module_type` 与 `client_key` 按类型或稳定键过滤完整节点（含 `config_json` 与绑定）。
- 确定候选后，可先调用 `design.check_candidate`（通过 `platform_read` 只读执行）检查新增/删除/改动、绑定迁移、共享样式影响、台账与联动引用及阻断/提示项；随后 `platform_write` 调用 `design.apply_node_edits`，`body` 传同一 `changes`，并生成一次 UUID 作为 `idempotency_key`。保存前服务端自动留存不含公开票据与凭据的可恢复快照（也可显式调用 `design.create_snapshot`），需要回退时按当前 `expected_version` 调用 `design.restore_snapshot` 恢复节点、绑定、页面样式与联动并生成新版本（不轮换公开票据）。回包丢失时，用 `design.read_edit_receipt` 按大屏 ID 和原 `command_id` 查回执；未查到时允许同键原参数重发。回执标记曾提交的版本，最新状态需读取结构核对。同键异参及过期基础版本是两种不同冲突。
- 视觉检查报告外层越界、疑似遮挡、文本溢出、素材故障，以及 2D 模块内部文本重叠、裁字、越界与重复/重叠设备。用 `intentional_overlaps` 中的 `covered` / `covering` 节点 ID 对排除已知叠放；用 `focus_entity_id` 裁切指定 2D 内部设备。对指定节点启用 `probe_bindings=true` 通过账号原有业务权限核对绑定样本，支持 `probe_offset`、`probe_limit`（1..50，默认 8）、`probe_entity_id` 与 `probe_field_key` 分页及过滤，并返回 `has_more`/`next_offset`、样本来源（点位取最近归档且显式标明非实时流，台账走 `ledger.read_batch_latest`）、质量与陈旧状态。静态配置模块可以没有绑定。

预览的文档读取与可选绑定核对共用 4 秒，浏览器渲染最多 17 秒。文档读取超时则预览失败。可选核对超时时仍返回截图，`binding_status.state` 为 `timeout`，`truncated` 为 `true`，并保留已完成的槽位。历史点位从 `detail_json.node_key` 读取，缺失的键标记为 `invalid_node_key`。

## 部署与复验

1. 更新平台镜像与认证种子，照现有部署流程同步路由规则。MCP 挂在 platform 的 API 角色，沿用受保护的网关前缀。不依赖 AI 助手部署；当同网关下部署了 `opcua-server`、`hierarchy-server` 或 `ai-server` 时，MCP 自动按需拉取其 `/api/v1/<svc>/openapi.json` 并按原网关与服务权限透传调用。
2. `PLATFORM_MCP_EDGE_URL` 填平台进程可访问的可信网关根地址。Compose 缺省为 `http://edge-gateway`。源码或 Windows 部署按实际内网地址配置。凭据只随目标业务请求发送，静态资源与同源 `openapi.json` 探测请求不带业务写副作用。
3. 平台镜像内置 Node、`playwright-core`、Chromium 和中文字体。源码部署在平台的 `nodetools` 目录执行 `npm ci`，安装 Chromium，必要时用 `PLATFORM_MCP_CHROMIUM` 指向浏览器可执行文件。网关须能提供 `/ai/index.html` 及其构建资源。
4. 以只读账号验证 `platform_describe(topic="caller")`、发现、专题手册和读取，再用有编辑/特效/采集/OPC UA 权限的测试账号建草稿、配主题与模型特效、放节点、查 `resolvedBindingRows`、绑定、校验和截图。修改一个可见字段后再次截图，核对版本和像素。用只读密钥尝试写入应得到工具错误及 HTTP 403；吊销后再次握手应得到 HTTP 401。

架构依据见 [ADR-0068](adr/0068-外部Agent通过平台MCP操作配置面.md)、[ADR-0069](adr/0069-三维模型声明式特效包与变量绑定.md)、[ADR-0070](adr/0070-三维模型特效插件化与分级安全运行时.md)、[ADR-0071](adr/0071-PLC原生协议扩展与西门子S7只读采集.md)，传输见 [MCP Streamable HTTP 规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。

操作详情中的 `call` 给出 MCP 调用名与参数位置，尖括号项需要按实际契约填写；`result` 说明工具返回形状。涉及自由 JSON 字段、多步直传或前置查询的操作自动附带 `usageGuide`（含前置操作名与专题指针）；涉及模块、大屏外观、三维特效与绑定的操作另提供 `moduleContract`、`dashboardAppearanceContract`、`effectAuthoringContract` 与 `bindingWireContract`。`authorization.serviceGuards` 显示当前路由声明的权限组及组内匹配方式，实际请求仍通过网关和服务鉴权。预览结果带有同一网关下的查看与编辑路径。

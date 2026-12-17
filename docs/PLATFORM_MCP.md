# 通过平台 MCP 操作数字孪生配置面

在支持 Streamable HTTP 的 MCP 客户端中添加远程服务器。地址为 `https://<你的网关>/api/v1/platform/mcp`，认证选择 Bearer Token，填入现有账号 API Key。平台「API 密钥」签发时只显示一次明文。给只读账号签发的密钥可查看其有权读取的内容，编辑、采集管理、台账管理、特效插件治理、建模与发布各自沿用目标接口的网关与服务权限。吊销、到期或停用账号会影响后续请求。

例如，支持以下 TOML 配置的客户端可从本地环境变量读取密钥。

```toml
[mcp_servers.digitaltwin]
url = "https://<你的网关>/api/v1/platform/mcp"
bearer_token_env_var = "DIGITALTWIN_API_KEY"
```

客户端先完成 `initialize`，再用 `tools/list` 读取五个常驻工具。服务支持 `2025-03-26`、`2025-06-18`、`2025-11-25` 三版协议，返回 JSON，跨请求无需会话粘滞，单条 JSON-RPC 请求上限 8 MiB（兼容 5 MiB `.dtefx.zip` 插件包 Base64 导入）。服务面向原生 Agent 客户端，带浏览器 `Origin` 的请求会被拒绝。

| 常驻工具 | 使用时机 |
| --- | --- |
| `platform_discover` | 空参数列全部 12 个功能组、9 份专题手册、5 个工具与入门步骤；传 `group`（含 `modules` / `tools` / `topics`）或 `search` 找操作、模块、工具与专题 |
| `platform_describe` | 四选一：`topic="tools"` 获取全部 5 个工具的完整使用手册（另有 `collection` / `ledger` / `modeling` / `reports` / `dashboard_appearance` / `model_effects` / `bindings` / `workflows` 领域专题）；`operation` 查路径/查询/body 契约、权限组、前置 `usageGuide` 与恢复策略（`include_output: true` 带出参）；`module_type` 查完整模块手册；`node_id` 查节点当前值与绑定。`section` 分段，`field` 查嵌套字段 |
| `platform_read` | 按操作名传 `path`、`query`、`body` 读取业务状态或执行无副作用预检/试算/推理（如 `modeling.find_command` 需顶层传 `idempotency_key`）。模块列表仅返回摘要，大屏结构可用 `view="outline"` 过滤 |
| `platform_write` | 用相同参数结构创建、修改、删除、发布或启动异步任务（不含只读大纲参数）。详情标明 `idempotencyKey: "required"` 时，在工具参数顶层提供稳定的 `idempotency_key` |
| `dashboard_preview` | 传 `dashboard_id` 与可选 `viewport`（`720p` / `1080p` / `4k` / `design`）渲染 PNG；支持未发布草稿、`changes` 内存预演（`set_config` / `patch_config`）、`sample_values` 模拟点位样本、`focus_node_id` 区域裁切、`diagnostics` 视觉诊断与 `probe_bindings` 绑定样本核对 |

所有 5 个常驻工具的 `inputSchema` 每个参数均自带中文 `description`，且 Agent 可随时通过 `platform_describe({"topic":"tools"})` 获取完整用法、参数语法、错误恢复和能力边界，无需依赖外部静态文档。

## 12 个业务功能组与 9 份自包含专题手册

以下功能组均可通过 `platform_discover(group="...")` 浏览，操作名直接交给 `platform_describe`。资源 ID、点位身份、模块槽名和版本号均取自前一步的实际结果。

| 功能组 | 覆盖能力与典型操作 |
| --- | --- |
| `collection` | OPC UA / Modbus / HTTP 数据源管理、OPC UA TLS 服务端证书发现与客户端证书管理、测试连接、分页浏览地址、建点/CSV 批量导入/批量删点、语义搜点、点位历史与分桶聚合 |
| `ledger` | 台账与列管理、列排序、公式校验与试算、记录录入与编辑、人工修正（`put_overrides` / `delete_overrides` / `clear_overrides`）、历史回填、公式重算、最新值与序列、公共公式库管理 |
| `equipment` | 车间/房间/空调台账与批量改派、外部 EMS 视图绑定、达标范围与两季达标配置、原始数据与房间实时读数、开机事件抽取与人工排除、空调预测模型/试算/停机失标/开机推荐/自学习/工作流绑定/OPC UA 预测下发 |
| `projects` | 大屏项目、项目主题与大屏模板管理、模板实例化 |
| `design` | 模块清单、大屏元数据与外观（`theme_json` / `chrome_json`）、缩略图、节点 CRUD、整树替换、局部节点编辑与回执、大纲过滤、复制与导入导出 |
| `bindings` | 节点数据槽绑定（实时点位 `opcua`、静态 `static`、派生 `computed`、历史序列 `archive`、台账 `dataset`）。**`detail_json` 线上契约一律使用 snake_case**（`node_key` / `dataset_key` / `range.last_window` / `from_ms` / `to_ms`） |
| `assets` | 图片、图标与 3D 模型素材检索、分类、直传凭证与确认、重命名、重压压缩档、替换内容与删除 |
| `effects` | **三维模型特效与插件治理**：全局特效插件库查询（含 `configSchema`、变量模板与预设）、导入 `.dtefx.zip` 插件包、发布/弃用/停用/删除版本；三维模型素材下的 v1 声明式 / v2 多插件组合特效方案 CRUD 与定义正文读取 |
| `modeling` | 算子目录、能管 BDM 取数目录、内置与自定义模板、工作流与文件夹、导入导出、定时训练规则、运行监控/取消/部署/删除、模型版本/归档/恢复/注册台账公式、模型实例、对外部署与换版/回滚、模型公式绑定、开放预测/异常检测/规则计算、持久建模命令回执查询（`modeling.find_command` / `modeling.get_command`） |
| `reports` | 报告模板 CRUD、校验、试算预览（`preview_template`）、Word 模板直传导入、生成任务、定时规则、运行设置（时区、定时开关与可用业务 API 连接） |
| `publication` | 大屏配置自检（`validate_dashboard`）、公开分享发布、发布状态核对与撤回 |
| `runtime_params` | 大屏、采集/归档、采集实时推送、台账采集、空调预测、分析建模、报告定时 7 组在线运行参数的查看、修改与恢复默认 |

## 大屏外观与三维特效配置

通过 `platform_describe` 的专题手册可直接取得与前端同步的完整枚举和示例：

1. **页面级与卡片级外观特效**：调用 `platform_describe({"topic": "dashboard_appearance"})`，取得内置主题（`theme_json.__base`，如 `dark-tech`、`cockpit-glass`）、画布背景底纹（`theme_json.__background`：`atlas` / `solid` / `mesh` / `mesh-dots`）、全屏卡片缺省（`chrome_json.card`）与单卡片覆盖（`config_json.__cardStyle`，含边框样式 `glow`/`breathe`/`glass`/`cut`/`bracket`、呼吸描边、四角辉光、毛玻璃模糊、标题脉动、悬停上浮与辉光、面板 3D 斜切与透视、读数字体）以及联动规则（`chrome_json.interactions[]`）Schema。
2. **三维模型特效与插件编排**：调用 `platform_describe({"topic": "model_effects"})`，按三层结构配置：
   - **插件库**：`effects.list_plugins` → `effects.get_plugin` 读取内置插件（`builtin.airflow`、`builtin.thermal`、`builtin.mechanics`、`builtin.holo-floor`、`builtin.material-theme-xray`）或自定义插件的 `configSchema` 与 `variables`；导入新插件包用 `effects.import_plugin`（Base64 编码 `.dtefx.zip`），发布用 `effects.publish_plugin_version`（需 `effect_plugin:manage` 权限）。
   - **模型特效方案**：`effects.create_model_effect` 在目标 3D 模型素材下创建 `schemaVersion: 2` 多插件组合方案（也兼容 `schemaVersion: 1` 声明式包），读取现有正文用 `effects.get_model_effect_definition`。
   - **孪生节点与变量绑定**：用 `design.apply_node_edits` 或 `design.update_node` 写入 `config_json.twin.model.effect`（`enabled`、`effectId`、`theme`、`xray`、`layerOverrides`、`showControls`、`variables[]`），并按 `variables[]` 顺序为 `mode: "point"` 的第 `i` 项绑定 `modelEffectValues[i].value`。
   - **内置 3D 场景与部件特效**：在 `config_json.twin` 中直接配置 `model.sceneEffects`（`starfield` 星空、`pedestal` 全息底座、`lightColumn` 光柱）、`parts[].effect`（`pulse`/`blink`/`steady`，绑 `partEffectValues[i].value`）及 `flows[]`（粒子能量流，绑 `flowValues[i].intensity` / `active`）。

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
- `version_guarded`（`design.replace_layout`、`reports.update_template`、`reports.update_schedule`）：带 `expected_version`，冲突时重读合并。
- `verify_before_retry`：无自动重放保证，丢包先查业务状态。

以下高危、凭据或原始二进制流端点有意保留在 MCP 目录之外：现场下发写值（`:write`）、`/internal/*` 内部面、探针（`/health` / `/ready`）、匿名公开面（`/public-*`）、账号与服务密钥管理、AI 供应商凭据与 OAuth 登录（`/llm-providers*` / `/llm-purposes*`）、已停用的历史部署密钥（`/api-keys*`），以及原始二进制文件下载（报告 `.docx`、训练 CSV 帧流、插件原始文件字节）。

## 从模块手册到节点修改

在五个常驻工具内完成以下流程。先调用 `platform_discover`，传 `group="modules"` 列出模块、`group="topics"` 列出专题，或搜“特效”“绑点”“折线图”“右下图”“截图”。每个命中项给出下一步调用。

- `platform_describe({"module_type":"category-combo-chart"})` 是完整模块手册。`section` 支持 `fields`、`bindings`、`appearance`、`examples`、`advanced`、`node`。包含坐标尺寸、配置字段及嵌套行、显示条件、缺省值、外观控件、真实示例、槽键（`detail_json` 已对齐线上 snake_case）和运行时事件。
- `platform_describe({"node_id":"<UUID>"})` 依据节点的真实模块附上当前配置与绑定。精准阅读使用 `field="series[0].width"` 或 `field="twin.model.effect"`；`series[].width` 一次读取所有系列的该字段。2D 和 3D 子编辑器的完整文档结构、枚举与引用可在 `advanced` 中读取。内联图片缺省只显示类型、哈希与字节数，`include_assets=true` 可显式读取原值。
- `platform_read` 调用 `design.read_node_outline`，`path` 传大屏 ID。可在工具参数顶层传 `region="bottom-right"`、`module_type` 或 `client_key`。象限按节点中心与祖先坐标估算，区域截图按实际渲染后的 DOM 边界。`design.read_dashboard` 指定 `view="outline"` 使用同一轻量查询。
- `dashboard_preview` 可传 `focus_node_id`、`diagnostics=true`、`sample_values`（`{node_key: 值}` 模拟点位读数）和临时 `changes`。补丁形如 `{"expected_version":21,"edits":[{"node_id":"<UUID>","set_config":{"gridColor":"#218dbb"},"patch_config":{"items[0].trueColor":"var(--state-success)","items[0].falseColor":"var(--state-danger)"}}]}`。基础版本须为实读值。返回候选 PNG、基础版本、字段差异和诊断；不会推进版本。`set_config` 合并指定顶层键（数组整项替换）；`patch_config` 按点分与非负数组下标路径局部修补嵌套对象或数组元素（不替换整数组）。可选 `geometry` 支持位置、尺寸、图层及显隐。
- `design.list_nodes` 可通过 `query` 传 `module_type` 与 `client_key` 按类型或稳定键过滤完整节点（含 `config_json` 与绑定）。
- 确定候选后，`platform_write` 调用 `design.apply_node_edits`，`body` 传同一 `changes`，并生成一次 UUID 作为 `idempotency_key`。回包丢失时，用 `design.read_edit_receipt` 按大屏 ID 和原 `command_id` 查回执；未查到时允许同键原参数重发。回执标记曾提交的版本，最新状态需读取结构核对。同键异参及过期基础版本是两种不同冲突。
- 视觉检查报告越界、疑似遮挡、文本溢出和素材故障。用 `intentional_overlaps` 中的 `covered` / `covering` 节点 ID 对排除已知叠放。对指定节点启用 `probe_bindings=true` 通过账号原有业务权限核对前八项绑定，并明确是否截断。点位样本取最近归档，不能证明实时通道健康；静态配置模块可以没有绑定。

预览的文档读取与可选绑定核对共用 4 秒，浏览器渲染最多 17 秒。文档读取超时则预览失败。可选核对超时时仍返回截图，`binding_status.state` 为 `timeout`，`truncated` 为 `true`，并保留已完成的槽位。历史点位从 `detail_json.node_key` 读取，缺失的键标记为 `invalid_node_key`。

## 部署与复验

1. 更新平台镜像与认证种子，照现有部署流程同步路由规则。MCP 挂在 platform 的 API 角色，沿用受保护的网关前缀。不依赖 AI 助手部署。
2. `PLATFORM_MCP_EDGE_URL` 填平台进程可访问的可信网关根地址。Compose 缺省为 `http://edge-gateway`。源码或 Windows 部署按实际内网地址配置。凭据只随目标业务请求发送，静态资源请求不带凭据。
3. 平台镜像内置 Node、`playwright-core`、Chromium 和中文字体。源码部署在平台的 `nodetools` 目录执行 `npm ci`，安装 Chromium，必要时用 `PLATFORM_MCP_CHROMIUM` 指向浏览器可执行文件。网关须能提供 `/ai/index.html` 及其构建资源。
4. 以只读账号验证发现、专题手册和读取，再用有编辑/特效/采集权限的测试账号建草稿、配主题与模型特效、放节点、绑定、校验和截图。修改一个可见字段后再次截图，核对版本和像素。用只读密钥尝试写入应得到工具错误及 HTTP 403；吊销后再次握手应得到 HTTP 401。

架构依据见 [ADR-0068](adr/0068-外部Agent通过平台MCP操作配置面.md)、[ADR-0069](adr/0069-三维模型声明式特效包与变量绑定.md)、[ADR-0070](adr/0070-三维模型特效插件化与分级安全运行时.md)，传输见 [MCP Streamable HTTP 规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。

操作详情中的 `call` 给出 MCP 调用名与参数位置，尖括号项需要按实际契约填写；`result` 说明工具返回形状。涉及自由 JSON 字段、多步直传或前置查询的操作自动附带 `usageGuide`（含前置操作名与专题指针）；涉及模块、大屏外观、三维特效与绑定的操作另提供 `moduleContract`、`dashboardAppearanceContract`、`effectAuthoringContract` 与 `bindingWireContract`。`authorization.serviceGuards` 显示当前平台路由声明的权限组及组内匹配方式，实际请求仍通过网关和服务鉴权。预览结果带有同一网关下的查看与编辑路径。

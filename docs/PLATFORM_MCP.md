# 用外部 Agent 制作大屏

在支持 Streamable HTTP 的 MCP 客户端中添加远程服务器。地址为 `https://<你的网关>/api/v1/platform/mcp`，认证选择 Bearer Token，填入现有账号 API Key。平台「API 密钥」签发时只显示一次明文。给只读账号签发的密钥可查看其有权读取的内容，编辑、采集管理、台账管理和发布各自使用目标接口的权限。吊销、到期或停用账号会影响后续请求。

例如，支持以下 TOML 配置的客户端可从本地环境变量读取密钥。

```toml
[mcp_servers.digitaltwin]
url = "https://<你的网关>/api/v1/platform/mcp"
bearer_token_env_var = "DIGITALTWIN_API_KEY"
```

客户端先完成 `initialize`，再用 `tools/list` 读取五个工具。服务支持 2025-03-26、2025-06-18、2025-11-25 三版协议，返回 JSON，跨请求无需会话粘滞。服务面向原生 Agent 客户端，带浏览器 Origin 的请求会被拒绝。

| 常驻工具 | 使用时机 |
| --- | --- |
| `platform_discover` | 空参数列功能组，传 `group` 或 `search` 找操作名、摘要和对应读写工具 |
| `platform_describe` | 提供 `operation` 取路径参数、查询参数、body schema、引用和幂等要求。需要出参时传 `include_output: true` |
| `platform_read` | 按操作名传 `path`、`query`、`body`，读取业务状态。模块列表只返回类型、名称和分类，选定模块后再取详情 |
| `platform_write` | 用相同参数结构提交业务写入。详情标明需要幂等键时，在工具参数顶层给出稳定的 `idempotency_key` |
| `dashboard_preview` | 传 `dashboard_id` 和可选的 `viewport`，得到已保存版本号、静态画面说明和可直接观看的 PNG |

## 从空项目到可发布大屏

以下操作名可以直接交给 `platform_describe`。资源 ID、点位身份、模块槽名和版本号均取自前一步的实际结果。

| 阶段 | 操作与验收 |
| --- | --- |
| 确定数据来源 | 在 `collection` 查已有数据源、按名称或语义匹配点位。按需创建数据源、测试连接、分页浏览地址并建点，批量配置用 `import_points`。保留服务返回的 `node_key` 和寻址校验结论 |
| 准备台账或设备 | `ledger` 支持建表、建列、公式验证、录入记录、读取最新值与序列。`equipment` 管理车间、房间和空调。显示来源按屏的实际需求选择 |
| 建立画布 | `projects.create_project` → `design.create_dashboard`，设置设计尺寸、主题与大屏外观。复用已有设计时可实例化模板、复制或导入大屏 |
| 选择模块与素材 | `design.list_module_types` → `design.read_module_type`，读取尺寸、配置字段、预设和绑定槽。`assets` 查图片、图标和模型，也支持申请直传凭证并确认上传 |
| 构图、调整和排错 | `design.create_node`、`update_node` 设置位置、宽高、父子关系、图层和配置。整树替换前先读当前版本，遇到版本冲突应重读并合并修改 |
| 绑定数据 | `bindings.create_binding` 把节点的实际槽接到点位、台账、静态或其他已支持的来源。例：数据卡片主读数槽是 `cellValues[0].value`，配置中的格子数组与绑定槽分别在模块详情中声明 |
| 需要建模或报告时 | `modeling` 查算子、建工作流、校验、训练、取运行结果和部署信息。`reports` 管理模板、生成任务和计划。长任务应保留返回的标识，按任务查询结果 |
| 验证与发布 | `publication.validate_dashboard` 检查配置问题，`dashboard_preview` 检查排版，再修改并重新截图。按需调用 `publication.publish_dashboard`，用 `read_dashboard_publication` 核对发布状态，撤回用 `unpublish_dashboard` |

例如，分两次调用读取数据卡片的真实配置与可绑定槽。

```json
{"name":"platform_describe","arguments":{"operation":"design.read_module_type"}}
```

```json
{"name":"platform_read","arguments":{"operation":"design.read_module_type","path":{"module_type":"data-card"}}}
```

创建节点时，坐标与大小使用大屏设计坐标系。以下为 `tools/call` 的参数示例。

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

## 画面与数据

截图以持有者的权限读取当前大屏，然后把这份文档交给隔离的 Chromium。浏览器使用网关当前部署的前端组件，直接渲染未发布草稿。预览不保存缩略图，不产生公开链接。默认 1080p，也接受 `720p` 和 `4k`。一次可渲染一张屏，每个 API 进程最多同时渲染两张。

画面反映布局、主题、已保存配置和静态绑定。点位实时流、台账查询、三维模型和站外资源不在本版截图中加载。同源素材库图片和图标可读取，单文件上限 16 MiB。核对实时值时另查点位或台账的时间、值与质量。模板中未接入的现场测点可显示空值。

业务调用结果随 MCP 文本内容返回。客户端应先检查 `isError`，再读取 `http_status`、业务错误码和 `trace_id`。详情中的幂等要求逐操作生效。写入超时应先读取结果，支持幂等重放时沿用同一个键。现场下发写值、账号管理、服务密钥管理不在本版操作目录内。

## 部署与复验

1. 更新平台镜像与认证种子，照现有部署流程同步路由规则。MCP 挂在 platform 的 API 角色，沿用受保护的网关前缀。不依赖 AI 助手部署。
2. `PLATFORM_MCP_EDGE_URL` 填平台进程可访问的可信网关根地址。Compose 缺省为 `http://edge-gateway`。源码或 Windows 部署按实际内网地址配置。凭据只随目标业务请求发送，静态资源请求不带凭据。
3. 平台镜像内置 Node、playwright-core、Chromium 和中文字体。源码部署在平台的 `nodetools` 目录执行 `npm ci`，安装 Chromium，必要时用 `PLATFORM_MCP_CHROMIUM` 指向浏览器可执行文件。网关须能提供 `/ai/index.html` 及其构建资源。
4. 以只读账号验证发现和读取，再用有编辑权限的测试账号建草稿、放节点、绑定、校验和截图。修改一个可见字段后再次截图，核对版本和像素。用只读密钥尝试写入应得到工具错误及 HTTP 403；吊销后再次握手应得到 HTTP 401。

架构依据见 [ADR-0068](adr/0068-外部Agent通过平台MCP操作配置面.md)，传输见 [MCP Streamable HTTP 规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。

操作详情中的 `call` 给出 MCP 调用名与参数位置，尖括号项需要按实际契约填写；`result` 说明工具返回形状。涉及模块的操作还提供 `moduleContract`，按其中的读操作取得可用字段、条件、数组项和绑定槽。`dashboard_preview` 的 `design` 尺寸保留画布宽高比，超过 4K 像素边界时等比缩小，适合和设计稿配准比较。

`authorization.serviceGuards` 显示当前平台路由声明的权限组及组内匹配方式。权限组描述用于规划调用，实际请求仍通过网关和服务鉴权。预览结果带有同一网关下的查看与编辑路径。

## 从模块手册到节点修改

在五个常驻工具内完成以下流程。先调用 `platform_discover`，传 `group="modules"` 列出模块，或搜“绑点”“折线图”“右下图”“截图”。每个模块命中项给出下一步调用。

- `platform_describe({"module_type":"category-combo-chart"})` 是完整模块手册。`section` 支持 fields、bindings、appearance、examples、advanced、node。包含坐标尺寸、配置字段及嵌套行、显示条件、缺省值、外观控件、真实示例、槽键和运行时事件。
- `platform_describe({"node_id":"<UUID>"})` 依据节点的真实模块附上当前配置与绑定。精准阅读使用 `field="series[0].width"`；`series[].width` 一次读取所有系列的该字段。2D 和 3D 子编辑器的完整文档结构、枚举与引用可在 advanced 中读取。内联图片缺省只显示类型、哈希与字节数，`include_assets=true` 可显式读取原值。
- `platform_read` 调用 `design.read_node_outline`，path 传大屏 ID。可在工具参数顶层传 `region="bottom-right"`、`module_type` 或 `client_key`。象限按节点中心与祖先坐标估算，区域截图按实际渲染后的 DOM 边界。`design.read_dashboard` 指定 `view="outline"` 使用同一轻量查询。
- `dashboard_preview` 可传 `focus_node_id`、`diagnostics=true` 和临时 `changes`。补丁形如 `{"expected_version":21,"edits":[{"node_id":"<UUID>","set_config":{"gridColor":"#218dbb"}}]}`。基础版本须为实读值。返回候选 PNG、基础版本、字段差异和诊断；不会推进版本。配置仅合并指定顶层键，数组作为单个值替换。可选 geometry 支持位置、尺寸、图层及显隐。
- 确定候选后，`platform_write` 调用 `design.apply_node_edits`，body 传同一 changes，并生成一次 UUID 作为 `idempotency_key`。回包丢失时，用 `design.read_edit_receipt` 按大屏 ID 和原 `command_id` 查回执；未查到时允许同键原参数重发。回执标记曾提交的版本，最新状态需读取结构核对。同键异参及过期基础版本是两种不同冲突。既有操作的恢复策略逐项见详情中的 recovery。
- 视觉检查报告越界、疑似遮挡、文本溢出和素材故障。用 `intentional_overlaps` 中的 covered / covering 节点 ID 对排除已知叠放。对指定节点启用 `probe_bindings=true` 通过账号原有业务权限核对前八项绑定，并明确是否截断。点位样本取最近归档，不能证明实时通道健康；静态配置模块可以没有绑定。

预览的文档读取与可选绑定核对共用 4 秒，浏览器渲染最多 17 秒。文档读取超时则预览失败。可选核对超时时仍返回截图，`binding_status.state` 为 `timeout`，`truncated` 为 true，并保留已完成的槽位。历史点位从 `detail_json.node_key` 读取，缺失的键标记为 `invalid_node_key`。

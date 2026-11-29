# 前端四分辨率可视化验证（2026-11-01）

> 快照边界：本记录来自原工作区，其中同时存在其它任务的未提交改动。原有大屏传输选项、流水线复制与错误提示改动未纳入本系列提交。干净抽取版已另做自动化与视觉验证，发布范围及日志见 [隔离交付记录](2026-11-02-isolated-release.md) 和 [议题 #362](https://github.com/timestone-org/digital-twin/issues/362)。后续新增的边界修复以隔离分支及正式 CI 为准，不把本记录的旧源码哈希冒充最终版本。

本次按用户确认，先交付当前工作区代码、自动化测试和视觉验证结果。
真实供应商及主环境数据库的未通过项保留在“真实性边界”和运行时报告中。

验证对象是本工作区 Vite 编译的真实 Vue 页面、`@dt/ui` 与业务弹窗，使用 Chromium
Headless Shell、1 倍设备像素比。API 在浏览器请求边界替换为基于仓库 OpenAPI 的
确定性样例；不创建真实项目、不保存业务表单、不调用真实模型或工业设备。

## 结果

| 范围                                                         | 状态数 | 四尺寸 case |
| ------------------------------------------------------------ | -----: | ----------: |
| 路由地址（含详情、子路由、旧地址重定向与错误页）             |     57 |         228 |
| 独立业务弹窗组件                                             |     82 |         328 |
| 页内弹窗及 AI 上下文四状态                                   |      9 |          36 |
| HTTP / Modbus、样式编辑、品牌主题、AI 截图和写确认、匿名登录 |      8 |          32 |
| 主导航、报告生成提示、建模改名、信任证书                     |      4 |          16 |
| 合计                                                         |    160 |         640 |

分辨率为 **1280×720、1920×1080、2560×1440、3840×2160**。覆盖当前
`web/app/src` 内使用 `DtModal` 的 90 个源文件、93 处弹窗声明；建模画布的
改名 / 快捷键 / 历史与 OPC UA 安全页的两种弹窗分别打开验证。

原布局 640 个 case 对应 636 张独立 PNG；四尺寸登录图在路由与变体分类中复用。
这些 case 无页面脚本异常、无文档横向越界、无弹窗越界、无当前顶层
弹窗关闭按钮及 footer 按钮被遮挡。叠层弹窗只要求最上层按钮可点击。
57 个路由地址的 228 组顶栏检查，累计检查 908 个控件，逐个滚入视野后均未离屏。
长表单补拍正文末端，保留内部滚动与固定操作区的证据。

人工查看了全部 720p 页面与弹窗缩略索引，并放大检查数据源长表单、2D 样式左侧
配置与右侧预览、管理列表、左右分栏工作面、AI 用量状态；同时抽查 1080p、2K、4K
原尺寸截图。AI 用量覆盖未知、约 85%、自动压缩中、25% 且已压缩两次。

发现并修复：大屏属性面板的“列数 / 行数 / 边距”固定三列在窄侧栏中挤掉数值。
`ChromePanel` 改为按可用宽度换列，修后 720p 数值可见；对应修前失败用例已补入
`web/app/tests/pages/DashboardEditor/components/ChromePanel.spec.ts`。

## 证据与复跑

以下路径以当时验收工作树的根目录为基准，产物保存在本机。交付范围及验证结果见
[前端布局交付 PR #367](https://github.com/timestone-org/digital-twin/pull/367)。

- 可筛选截图索引 `logs/visual-validation-20261101/index.html`
- 最终数字 `logs/visual-validation-20261101/summary.json`
- 逐 case 结果 `logs/visual-validation-20261101/results.json`
- 顶栏控件检查 `logs/visual-validation-20261101/header-results.json`
- 修后 720p 大屏编辑器 `logs/visual-validation-20261101/finalchecks/720p/--dashboards--sample--edit.png`
- 720p 样式配置与预览 `logs/visual-validation-20261101/variants/720p/twin2d-style-config-preview.png`
- 720p HTTP 长表单 `logs/visual-validation-20261101/variants/720p/source-http.png`

持有历史复跑工具时，先在 `web/` 启动 `pnpm dev --host 127.0.0.1`，再在当时的工作树根目录执行：

```sh
logs/visual-validation-20261101/rerun.sh
```

复跑工具与完整样例位于同一证据目录，依赖 `uv`、Playwright 1.64.1 和本机 Chromium。
浏览器路径可用 `DT_VISUAL_CHROMIUM` 覆盖。工具只在执行期间复制临时页面到
`web/app`，退出时自动清理；交付时生产目录中没有该验证入口。

## 真实性边界

本轮证明前端实际渲染与布局，不等于真实后端联调或全功能验收。模拟数据保留 OpenAPI
响应形状，但不覆盖所有业务组合、真实素材、训练产物与模型提供方行为。

本地环境的 `POST http://127.0.0.1:8080/api/v1/auth/sessions` 返回 HTTP 500，
业务码 `50000`，追踪标识 `31a9c1bda4e96c6b185da1ace92028b2`。进一步检查
`GET /api/v1/auth/ready` 返回 503、失败依赖为 `postgres`，日志为
`asyncpg.connect` 超时。该既有环境问题阻止了通过该栈的真实登录，
未改变数据库或凭据配置。后续使用独立验收栈的只读浏览见补验记录。

## 配套功能检查

最终工作区的前端单元、组件与契约测试共 **20,409 条通过**；行覆盖率 **98.19%**、
分支覆盖率 **94.36%**，相对 `origin/main` 的已跟踪改动行覆盖率 **97%**。
生产构建与 `scripts/ci-local.sh --fast` 全部通过。AI 助手后端单元与契约测试 **862 条通过**，新增上下文核心模块
覆盖率 **95.67%**；共享 `llmcore` 的单元与契约测试也通过。

使用率事件覆盖生成中更新、压缩前后、停止、异常与历史恢复；模型切换覆盖运行中
互斥、等待确认期间保留草稿、失败保留原模型，以及卸载或换会话后的晚响应。
这些自动化结果与上面的截图共同构成本地验证，不替代真实模型、数据库与业务环境验收。

## 补验：完整助手 Dock 与模型确认恢复

在原 640 个布局 case 之外，新增 **48 个 case**：真实 `useAiPanel`、模型选择逻辑、
`AiDock`、`AiAssistantPanel` 与 `AiComposer`，按普通 / 放大两档与四分辨率覆盖：

1. 正常就绪、已有 25% 用量与两次压缩记录。
2. 约 85%、压缩中，停止按钮保持可见。
3. 模型 PATCH 在途，禁止发送与再次选择模型。
4. PATCH 回执丢失、随后 GET 核验也失败，显示未确认状态与“重新核验模型”。
5. 手动重新核验在途，发送继续禁用。
6. GET 成功确认备用模型，清除旧模型用量，恢复发送。

模型 PATCH、GET 使用浏览器边界的延迟 / 失败样例，实际走前端选择与核验逻辑；
用量与运行状态为视觉样例注入，不声称调用了真实模型提供方。请求清单只有一次
PATCH，失败后一次 GET，手动核验再 GET，没有写重试。48 个 case 均无脚本异常、
控件遮挡或禁发断言失败；草稿全程保留。人工放大检查了 720p 的所有状态与放大档。

- 助手状态结果 `logs/visual-validation-20261101/ai-dock-results.json`
- 实际模拟请求链 `logs/visual-validation-20261101/ai-dock-requests.json`
- 720p 未确认状态及恢复入口 `logs/visual-validation-20261101/ai-dock/720p/model-unconfirmed.png`
- 720p 压缩中与停止按钮 `logs/visual-validation-20261101/ai-dock/720p/compressing.png`

持有历史复跑工具时，可只复跑新增助手状态，入口为 `logs/visual-validation-20261101/rerun-ai-dock.sh`。
临时验证入口在补验结束后再次清理。

独立以当前源码重建覆盖清单，核对路由路径、每个使用 `DtModal` 的源文件、页内
弹窗分支与已保存截图：57 条地址、90 个文件、93 处声明，缺失地址 / 文件 / 分支
均为空。本机覆盖清单为 `logs/visual-validation-20261101/inventory.json`。

## 补验：真实认证与平台的只读浏览

原 8080 栈的 PostgreSQL 问题仍在。另使用已存在的独立报告验收栈
`http://127.0.0.1:18081`，当前工作区前端通过 `http://127.0.0.1:5174/ai/`
代理连接。该栈认证与平台就绪，源码版本可能早于本次 AI 后端改动，不能用来
证明本次新后端已部署。

登录真实返回 HTTP 201。凭据通过 Docker inspect 只读到脚本内存，令牌仅进入
临时浏览器上下文，没有保存密码、令牌或 storage-state 文件。随后实际访问
33 条静态路由，在 720p 留图；打开新建报告模板、新建定时规则、新建用户、新建
角色四种真实表单，四尺寸留图；读取已有报告模板的真实详情，四尺寸留图。
合计 **53 个真实只读 case**，未注入 API 样例，没有提交表单、保存或删除业务数据；
浏览器业务非 GET 请求清单为空。

真实认证与平台页面没有脚本异常或平台业务 API 的 4xx / 5xx。该精简验收栈未部署
助手、层级图、知识库与 OPC UA 服务，对应能力探测 / 列表接口返回 502，按环境
缺席记录，没有伪造成功数据。缺席服务页面仍能渲染错误或不可用状态，未出现
脚本异常。33 条路由的控制台专项检查共记录 40 条错误，全部对应上述缺席服务的
502 资源请求；没有其它控制台错误或警告。大屏、台账与建模流水线的真实列表为空，
未伪造相应详情样例。

- 真实页面与弹窗结果 `logs/visual-validation-20261101/real-smoke-results.json`
- 真实报告详情结果 `logs/visual-validation-20261101/real-detail-results.json`
- 真实控制台清单 `logs/visual-validation-20261101/real-console.json`
- 业务写请求清单 `logs/visual-validation-20261101/real-smoke-write-requests.json`
- 真实报告编辑器 720p `logs/visual-validation-20261101/real-smoke/720p/--reports--templates--01a18ac7-51dd-73a1-9815-109b3f3d7f6a.png`

前三组共 **741 个尺寸状态 case、737 张独立 PNG**：原布局 640、完整助手补验 48、真实只读 53；
四尺寸登录图在路由与变体分类中复用。
下节另记专用合成资源的写入验收。真实模型提供方、设备采集、训练与报告生成
不属于本报告的验收范围。

## 补验：真实 UI 合成写入与布局不变量

继续在独立本地验收栈，通过当前 5174 前端 UI 创建本次专用项目和大屏，操作范围
由本轮合成名称及创建返回的 UUID 限定。实际 UI 完成以下链路：

1. Home 新建项目，HTTP 201；新建大屏，HTTP 201。
2. 打开大屏编辑器，点击添加并选中纯静态 `text-block`，在专属配置里填写验收文字。
3. 点击保存，`:replace-layout` 返回 200、`row_version=2`、一个模块；自动缩略图
   PUT 返回 200。随后真实 API 读回确认模块类型、文字和空绑定与 UI 输入一致。
4. 键盘调整左右分隔条，从 220px 到 284px。模块设计几何保持
   `x=80 / y=80 / w=320 / h=72`，保存按钮仍禁用，API 的节点与配置逐字段未变。
5. 重新打开编辑器，实际画布与配置面板均保留已保存文字；补拍 720p、1080p、2K、4K。
6. 回 Home 在项目设置中改名并点击保存，PATCH 返回 200，响应名称一致。

最终专用项目为 `01a194d5-ea37-7691-9fad-e315b92dd993`，大屏为
`01a194d5-ec57-7ad1-97e5-7065dc5cd092`。结束时先核对归属及合成名称，再逐个按
精确 UUID 删除；大屏与项目均返回 DELETE 204，随后各自 GET 返回 404。
没有按前缀批量删除、没有修改或删除既有资源，没有未知写结果或业务写重试。
该组明确包含合成业务写入，和前文 53 个只读 case 的空写请求清单相互独立。

新增 9 张过程与回放截图，无脚本异常。两轮前置自动化因缺少节点点选、字段标签
空白匹配不当而中止，属于脚本定位问题；各轮已创建资源也按返回 UUID 清理，均经
204 / 404 核实，失败画面及台账分别归档保留。

- 最终写入、读回与清理台账 `logs/visual-validation-20261101/real-write-result.json`
- 720p 保存后重开 `logs/visual-validation-20261101/real-write/720p/saved-editor-reopened.png`
- 4K 保存后重开 `logs/visual-validation-20261101/real-write/4k/saved-editor-reopened.png`
- 第一轮定位中止及精确清理 `logs/visual-validation-20261101/real-write-attempt1/real-write-result.json`
- 第二轮定位中止及精确清理 `logs/visual-validation-20261101/real-write-attempt2/real-write-result.json`

最终截图索引共 **750 个 case、746 张独立 PNG**：原布局 640、完整助手 48、真实只读 53、合成写入 9；
四尺寸登录图在路由与变体两个分类中复用，未删除案例，也未复制图片增加数量。
`summary.json` 和截图索引将真实只读、真实合成写入与模拟 API 分开标识。

## 本次变更的配套回归结果

当前最终前端测试 **20,409 项通过**，行覆盖 **98.19%**、分支覆盖 **94.36%**。
增量覆盖工具报告 **97%**（629 行、缺失 13 行）；生产构建通过。
本地 `--fast` 最终 **27 项检查全部通过**。原始日志分别为
`/tmp/dt-web-incremental-runtime.log`、`/tmp/dt-web-build-live-validation.log` 和
`/tmp/dt-goal-fast-runtime-validation.log`。

新助手的数据库、SSE 与跨网络模型协议验收记录见
[AI 助手运行时验收](2026-11-01-assistant-runtime.md)。这些结果与本报告的前端
可视化 / 合成业务写链证据分别成立，不把模型协议模拟等同于真实供应商验收。

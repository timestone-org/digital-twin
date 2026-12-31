"""工具总手册与采集、台账、建模、报告领域专题手册。"""

from collectwire.http import HttpOptions
from platform_server.apps.report.services.document import (
    data_node_spec_schema,
)

_TOOLS_MANUAL_BASE: dict[str, object] = {  # 常驻工具总手册基础内容
    "topic": "tools",
    "summary": (
        "全部 5 个平台 MCP 工具的参数细节、返回格式、"
        "错误处理、恢复策略、权限自检与能力边界"
    ),
    "recommendedFlow": [
        (
            "1. 首次接入先调用 platform_discover({}) 列全部 16 个功能组、"
            "14 份专题手册、已部署服务状态与自身账号摘要，"
            "或调用 platform_describe(topic='caller') 查看完整权限码清单。"
        ),
        (
            "2. 执行前先调用 platform_describe：operation 查接口入参、"
            "权限与前置指引（include_output=true 带出参）；"
            "module_type/node_id 查大屏模块及实测绑定槽映射；topic 查领域专题。"
        ),
        (
            "3. 只读查询、预检、试算、探针与推理走 platform_read；"
            "创建/修改/删除/发布走 platform_write；"
            "大屏草稿与候选修改截图诊断走 dashboard_preview。"
        ),
    ],
    "tools": {
        "platform_discover": {
            "purpose": (
                "发现全部功能组（含同网关下的 opcua/hierarchy/knowledge/"
                "assistant）、操作、大屏模块、常驻工具、专题手册与服务在线态。"
            ),
            "parameters": {
                "group": (
                    "可选。留空列全部分组与专题；可填任意业务分组名，"
                    "或 modules / tools / topics。"
                ),
                "search": (
                    "可选。中文业务词或英文操作名关键词（忽略大小写）。"
                ),
            },
            "examples": [
                {"name": "platform_discover", "arguments": {}},
                {"name": "platform_discover", "arguments": {"group": "opcua"}},
                {"name": "platform_discover", "arguments": {"search": "绑点"}},
                {"name": "platform_discover", "arguments": {"group": "topics"}},
            ],
        },
        "platform_describe": {
            "purpose": (
                "按需展开单一目标的详细契约或手册"
                "（operation / module_type / node_id / topic 四选一）。"
            ),
            "parameters": {
                "operation": (
                    "已登记操作名，返回 path/query/body/recovery/权限组。"
                ),
                "module_type": (
                    "大屏模块类型，返回完整配置字段、槽位索引规则、外观、"
                    "预置样式/部件清单与创建示例。"
                ),
                "node_id": (
                    "画布节点 UUID，按真实模块附带当前配置、绑定与"
                    "逐槽实体解析表（resolvedBindingRows）。"
                ),
                "topic": (
                    "14 份专题名：tools / caller / collection / ledger / "
                    "equipment / modeling / reports / dashboard_appearance / "
                    "model_effects / bindings / opcua / hierarchy / "
                    "knowledge / workflows。"
                ),
                "section": (
                    "仅 module_type/node_id 可用："
                    "all / fields / bindings / appearance / "
                    "examples / advanced / node。"
                ),
                "field": (
                    "仅 module_type/node_id 可用，定位单个字段；支持 "
                    "series[0].width、series[].width、"
                    "__cardStyle.borderStyle、twin.model.effect、"
                    "twin2d.nodes[]、node.x。"
                ),
                "include_assets": (
                    "默认 false（内联图片返 sha256 摘要）；true 返原文。"
                ),
                "include_output": (
                    "仅 operation 可用，true 时附带 OpenAPI responses。"
                ),
            },
        },
        "platform_read": {
            "purpose": "执行只读查询及无副作用预检、探针、导出、试算与推理。",
            "parameters": {
                "operation": "tool='platform_read' 的已登记操作名。",
                "path / query / body": (
                    "按 platform_describe(operation=...) 填写。"
                ),
                "idempotency_key": (
                    "仅必填该请求头的查询需要（如 modeling.find_command）。"
                ),
                "view / region / module_type / client_key": (
                    "大屏轻量大纲过滤：传 view='outline'，"
                    "按象限/模块/client_key 筛节点；design.list_nodes 也支持在 "
                    "query 中按 module_type / client_key 过滤完整节点。"
                ),
            },
        },
        "platform_write": {
            "purpose": "执行创建、修改、删除、发布或启动异步任务。",
            "parameters": {
                "operation": "tool='platform_write' 的已登记操作名。",
                "path / query / body": (
                    "按 platform_describe(operation=...) 填写。"
                ),
                "idempotency_key": (
                    "describe 标明 idempotencyKey='required' 时必填；"
                    "design.apply_node_edits 必须为 UUID。"
                ),
            },
            "patchConfigLimit": (
                "design.apply_node_edits 的 patch_config 仅支持清单中声明了 "
                "fields/item_schema 的配置字段；局部修改 twin-2d-view 的样式、"
                "单台设备、图元、状态变体、连线或画布请用 twin2d_ops；"
                "整体替换 twin / twin2d 用 set_config"
                "（均自动执行绑定防错绑重映射）。"
            ),
            "candidateAndSnapshots": (
                "保存前可调 design.check_candidate 做候选只读预检；批量绑点走 "
                "bindings.plan_bindings 与 apply_bindings；全屏数据质量走 "
                "design.inspect_data_quality；授权只读实时通道走 "
                "design.inspect_live_runtime（与隔离预览分离）；隔离交互走 "
                "design.verify_interactions；3D 实体局部读写走 "
                "design.inspect_twin3d 与 manage_twin3d_entities；画布排版与"
                "克隆走 arrange_nodes / clone_nodes / mutate_config_rows；"
                "快照对比与恢复走 compare_snapshots / restore_snapshot；"
                "浏览器草稿遵循 ADR-0023，仅经限时 draft-bridge 授权共享。"
            ),
        },
        "dashboard_preview": {
            "purpose": (
                "在隔离 Chromium 中渲染大屏草稿或未保存候选修改为 PNG。"
            ),
            "parameters": {
                "dashboard_id": "大屏 UUID（必填）。",
                "viewport": (
                    "720p / 1080p（默认） / 4k / design（按画布设计比）。"
                ),
                "changes": (
                    "可选，与 design.apply_node_edits 相同的内存候选补丁"
                    "（支持 set_config 顶层合并、patch_config 嵌套修补与 "
                    "twin2d_ops）。"
                ),
                "candidate": (
                    "可选，全量候选画面预演，一次覆盖增删外层节点、编辑节点、"
                    "改绑、theme_json 与 chrome_json，返回基础版本、"
                    "变更摘要与警告，严禁落库或改缩略图。"
                ),
                "sample_values": (
                    "可选，模拟实时点位读数映射（node_key -> 值，≤500 项），"
                    "用于预览开关量颜色、阈值告警等动态展示，不连接现场实时流。"
                ),
                "focus_node_id": (
                    "可选，按渲染后 DOM 裁切单节点；probe_bindings 必填。"
                ),
                "focus_entity_id": (
                    "可选，按 2D 孪生内部设备 ID 裁切并聚焦内部视觉诊断。"
                ),
                "diagnostics": (
                    "true 时输出越界、疑似遮挡、文本溢出、素材失败及 2D 内部"
                    "文本重叠/裁字/越界/重复设备诊断。"
                ),
                "probe_bindings": (
                    "true 时按账号权限核对目标节点绑定样本；可配合 "
                    "probe_offset / probe_limit(1..50) / probe_entity_id / "
                    "probe_field_key 分页与按实体/槽位过滤。"
                ),
                "intentional_overlaps": (
                    "已知合理叠放的 {covered, covering} 节点对。"
                ),
            },
            "limits": (
                "默认静态预览不加载实时点位流、台账查询、3D 模型与站外资源"
                "（传 sample_values 时仅在隔离浏览器内注入模拟点位帧）；"
                "单进程最多并发 2 张，文档+核对限时 4s，渲染限时 17s。"
            ),
        },
    },
    "responseAndErrorContract": {
        "success": (
            "检查 isError=false；业务结果在 content[0].text 的 JSON，"
            "含 http_status 与 response.data。"
        ),
        "failure": (
            "isError=true 时先读 structuredContent.error"
            "（含 http_status、code、message、fields、trace_id、"
            "recovery；建模 409 进行中还附带 command_id）。"
        ),
        "recoveryModes": {
            "read": "只读，可直接重试。",
            "transactional_receipt": (
                "大屏局部编辑（UUID 键），丢包查 design.read_edit_receipt。"
            ),
            "durable_command": (
                "建模写命令，丢包或 409 进行中查 "
                "modeling.find_command 或 modeling.get_command。"
            ),
            "task_receipt": "报告生成/导入任务，同键同参重发返原任务。",
            "cached_receipt": "24 小时内同账号同参数安全重放。",
            "version_guarded": (
                "带 expected_version 或 revision，409 时先重读再合并。"
            ),
            "verify_before_retry": "无重放保证，丢包先查询业务状态。",
        },
    },
    "exclusions": (
        "采集现场下发写值（collect-points:write）、/internal/*、探针、"
        "匿名公开面、账号/角色/API 密钥管理面、AI 供应商凭据与 OAuth、"
        "浏览器 SSE 对话流（:advance）以及原始二进制下载均不在 MCP 目录内。"
    ),
}

_OPCUA_PROTOCOL: dict[str, object] = {  # OPC UA 采集协议配置手册
    "endpoint": "opc.tcp://<host>:<port>[/path]",
    "addressSyntax": "OPC UA NodeId，如 ns=2;s=Temp1 或 ns=2;i=1001。",
    "optionsJson": {
        "security_mode": "None（默认）或 SignAndEncrypt。",
        "security_policy": "None（默认）或 Basic256Sha256。",
        "server_certificate_sha256": (
            "加密采集必填：64 位小写十六进制指纹，"
            "由 collection.discover_certificate 获取。"
        ),
        "server_certificate_der": (
            "可选：discover_certificate 返回的 Base64 DER 证书。"
        ),
    },
    "encryptionNotes": (
        "启用 SignAndEncrypt + Basic256Sha256 时须匿名认证"
        "（清空 username 与 credential），并确保已有客户端证书"
        "（collection.get_client_certificate / "
        "create_client_certificate）。"
    ),
}

_MODBUS_PROTOCOL: dict[str, object] = {  # Modbus TCP 采集协议配置手册
    "endpoint": "modbus+tcp://<host>:<port> 或 <host>:<port>（只读）",
    "addressSyntax": (
        "area:zero_based_offset:value_kind；"
        "coil/discrete 仅支持 bool；holding/input 支持 "
        "int16 / uint16 / int32 / uint32 / float32 / float64，"
        "偏移 0..65535，例 holding:0:float32。"
    ),
    "optionsJson": {
        "device_id": "从站号字符串 0..247（默认 '1'）。",
        "byte_order": "big（默认）或 little。",
        "word_order": "big（默认）或 little。",
        "max_registers_per_request": "单次读寄存器数 1..120（默认 '120'）。",
        "max_bits_per_request": "单次读位数 1..512（默认 '512'）。",
        "max_requests_per_cycle": "每周期最大请求数 1..8（默认 '2'）。",
    },
}

_S7_PROTOCOL: dict[str, object] = {  # 西门子 S7 采集协议配置手册
    "endpoint": "s7://<ip>:<port>（默认端口 102，只读轮询，周期 >= 1000ms）",
    "addressSyntax": (
        "DB<编号>:字节偏移[.位]:类型 或 <I|Q|M|V>:字节偏移[.位]:类型；"
        "bool 必带位号 0..7（例 DB10:0.3:bool），"
        "标量支持 int8/uint8/int16/uint16/int32/uint32/float32/float64/time，"
        "字符串支持 string[1..200] 与 char[1..200]（例 DB10:8:float32）。"
    ),
    "optionsJson": {
        "plc_model": (
            "s7_1200（默认）/ s7_1500 / s7_300 / s7_400 / "
            "s7_200_smart / custom。"
        ),
        "connection_mode": "rack_slot（默认）或 tsap（S7-200 Smart）。",
        "rack": "机架号 0..7（默认 '0'）。",
        "slot": "槽号 0..31（1200/1500 默认 '1'，300 默认 '2'）。",
        "local_tsap": "4 位十六进制（默认 '0100'）。",
        "remote_tsap": "4 位十六进制（默认 '0200'）。",
        "connection_type": "pg / op（默认）/ s7_basic。",
        "max_pdu_bytes": "单包 PDU 预算 240..960（默认 '240'）。",
        "max_gap_bytes": "同区合并允许空洞字节 0..16（默认 '0'）。",
        "max_requests_per_cycle": "每周期最大请求数 1..16（默认 '4'）。",
    },
}

_POINT_IDENTITY_AND_IMPORT: dict[str, object] = {  # 点位标识、导入与语义索引
    "nodeKey": "{source_id}:{code}；code 不可改，address 可改。",
    "importPoints": (
        "collection.import_points 每批最多 200 条、整批原子，"
        "需 idempotency_key；空白字段不改，明确 0/false 生效。"
    ),
    "semanticSearchAndEmbeddings": (
        "collection.list_matches 支持按自然语言描述语义搜点（传 "
        "semantic=false 切纯关键词）；查向量状态用 "
        "collection.read_point_embeddings，全量/增量重建向量用 "
        "collection.rebuild_point_embeddings（需 idempotency_key；"
        "无 AI 编排部署时向量端点由边缘返回 404，可改用纯关键词搜点）。"
    ),
    "historyAggregation": (
        "point-histories:aggregate 需双向有界时间窗；"
        "aggregate 可选 avg/max/min/sum/count，累积量建议用 max。"
    ),
}

_LEDGER_MANUAL: dict[str, object] = {  # 台账领域专题手册
    "topic": "ledger",
    "summary": (
        "台账建表建列（aggregate/manual 与 8 种聚合）、完整公式语法、"
        "values 字典键、人工修正、历史回填、重算与公共公式库"
    ),
    "tablesAndColumns": {
        "collectModes": (
            "collect_mode 可选 aggregate（按周期聚合采集点位自动生成行）或 "
            "manual（人工/接口录入行）。"
        ),
        "columnSources": (
            "source 可选 point（绑采集点位 node_key 并配 agg）、"
            "manual（人工录入）或 formula（公式列）；"
            "data_type 可选 number / string / bool。"
        ),
        "aggFunctions": (
            "点位列聚合口径 agg 支持 8 档：avg / count / delta（区间增量） / "
            "first / last / max / min / sum。"
        ),
        "valuesFormat": (
            "ledger.create_record / update_record / put_overrides / "
            "preview_formula 的 values 为 {<列 key>: <值>} 字典；"
            "先调 ledger.list_columns 获取各列 key 与类型，未定义键会被丢弃。"
        ),
    },
    "formulas": {
        "syntax": {
            "sameRowColumn": "{col_key}（引用本表同行另一列）。",
            "crossTableColumn": (
                "{table_code.col_key}（点号分隔，引用其他台账列）。"
            ),
            "libraryCall": (
                "@formula_code(arg1, arg2) 调用公共公式库；"
                "零参公式必须带空括号 @formula_code()。"
            ),
            "previousRow": (
                "PREV({col_key}) 或 PREV({col_key}, steps) 向前取历史行。"
            ),
            "timeWindow": (
                "时间窗聚合函数如 SUM_WINDOW({col_key}, '24h') / "
                "AVG_WINDOW(...)，时间单位支持 s/m/h/d/w/mo/y "
                "及中文秒/分/时/天/周/月/年。"
            ),
            "modelPredict": (
                "模型公式通过 modeling.register_formula 注册后在列公式中调用。"
            ),
        },
        "functionsDiscovery": (
            "先调 ledger.list_formula_functions 获取全部内置函数名与参数签名。"
        ),
        "validation": (
            "创建/修改公式列前，先用 ledger.validate_formula "
            "校验语法与依赖环，用 ledger.preview_formula 试算。"
        ),
        "library": (
            "公共公式库用 ledger.list_formulas / create_formula，"
            "反查用 list_formula_usages，恢复用 restore_formula；"
            "模型公式走 modeling.register_formula / create_model_binding。"
        ),
        "datasetKey": (
            "大屏绑定或跨模块引用台账列时使用 ds:{台账 code}:{列 key}。"
        ),
    },
    "overridesAndJobs": {
        "overrides": (
            "人工修正优先于采集与录入值，出参 values 为生效值；"
            "单行修改 put_overrides，撤销 delete_overrides，"
            "按列批量撤销 clear_overrides。"
        ),
        "backfillAndRecompute": (
            "start_backfill 与 start_recompute 为异步任务且需 "
            "idempotency_key；轮询用 read_backfill / read_recompute，"
            "取消回填用 cancel_backfill。"
        ),
        "latestAndSeries": (
            "单表最新值用 ledger.read_latest，多表按编码批量读取最新值用 "
            "ledger.read_batch_latest（每次最多 100 个编码，重复编码自动去重，"
            "未知编码返回 is_missing=true）；时间序列用 ledger.read_series。"
        ),
    },
}

_MODELING_MANUAL: dict[str, object] = {  # 分析建模专题手册
    "topic": "modeling",
    "summary": (
        "算子 config_schema、PipelineGraph 1.0/1.1 契约、能管 BDM 目录、"
        "模板/实例配置、开放推理三类端点、定时自动换版与持久命令回执"
    ),
    "graphAndConfigDiscovery": {
        "operators": (
            "先调 modeling.list_operators 获取全部算子 code、类别、"
            "输入/输出端口契约（如 frame@v1 / model@v1 / metrics@v1）与 "
            "config_schema，按 config_schema 构造 GraphNode.config。"
        ),
        "graphFormat": {
            "formatVersion": (
                "format_version='1.0' 不允许携带 observations 字段；"
                "若使用只读观察节点（observations 数组），必须显式设 "
                "format_version='1.1' 且提供 observations 列表。"
            ),
            "nodeAndEdge": (
                "GraphNode.id 须匹配 ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$，"
                "alias 仅作展示；GraphEdge 必须指明 from_node / from_port / "
                "to_node / to_port 且两端端口 contract 完全相等。"
            ),
            "hvacSources": (
                "空调建模数据源算子 hvac_startup_source 与 "
                "hvac_shutdown_source 直接读取平台已抽取的开关机事件批次，"
                "详见 topic='equipment'。"
            ),
        },
        "templatesAndInstances": (
            "基于模板配置时，先调 modeling.list_builtin_templates 或 "
            "list_templates，再调 get_template_configuration / "
            "get_instance_configuration 获取参数 Schema，"
            "然后提交 create_workflow_from_template 或 create_instance。"
        ),
        "bdmCatalogs": (
            "使用能管取数算子前，先调 modeling.get_bdm_capabilities、"
            "list_bdm_catalog、list_bdm_indicators、list_bdm_systems "
            "获取可用点位、指标与系统编码。"
        ),
    },
    "deploymentAndInference": {
        "publishAndSwitch": (
            "训练完成后用 modeling.deploy_run 一步发布，或 "
            "publish_version + create_deployment 发布；"
            "换版用 switch_deployment，回退用 rollback_deployment。"
            "定时训练自动换版（save_pipeline_schedule）在替换已有部署时"
            "仅在共同留出样本 MAE/错误率严格改善且至少 5 行时放行。"
        ),
        "openModels": (
            "调用推理前先调 modeling.get_open_model_signature 查输入输出字段；"
            "监督回归/分类走 predict_open_model，无监督异常检测走 "
            "detect_open_model，规则计算与流向追溯走 calculate_open_model。"
        ),
        "durableCommands": (
            "modeling 写操作多为持久命令（durable_command）："
            "必填 idempotency_key；丢包或 409 进行中时，用同键查 "
            "modeling.find_command 或按 command_id 查 get_command。"
        ),
        "equipmentPointer": (
            "空调台账、开关机事件、预测补全与 OPC UA 下发已独立成专题，"
            "请调用 platform_describe(topic='equipment')。"
        ),
    },
}

_REPORTS_API_AND_FLOWS: dict[str, object] = {  # 报告数据源与流程说明
    "dataSources": {
        "ledger": "直接使用台账表 code（如 table='energy_daily'）。",
        "collect": (
            "在模板 collect_sources[] 定义采集来源 code（引用前缀为 "
            "table='collect:{code}'），支持 mode='live'（实时快照）与 "
            "mode='archive'（历史归档，bucket 可选 raw/minute/hour/day/month，"
            "agg 支持 8 档聚合），points[] 映射 key/name/node_key/unit。"
            "注意：时间偏移与窗口只在 collect_sources 项上配置，"
            "引用它的指标/图表不可重复设 offset/window/anchor。"
        ),
        "api": (
            "先调 reports.list_api_connections 或 read_report_runtime_settings "
            "查已授权连接；在线新建/编辑/删除第三方 HTTP/HTTPS 连接用 "
            "reports.create_api_connection / update_api_connection / "
            "delete_api_connection，配置期一键识别响应字段与样例用 "
            "reports.probe_api_source。"
            "在模板 api_sources[] 定义 code 后以 table='api:{code}' 引用；"
            "time_window_mode 支持 strict（默认）/ filter / ignore，"
            "支持 allow_missing_fields 宽容模式。"
        ),
        "periodVariables": (
            "api_sources 的 path/query/body 支持双花括号报告期变量："
            "{{period}}、{{start}}、{{end}}、{{start_date}}、{{end_date}}、"
            "{{timezone}}，以及日历偏移 {{year±N:YYYY}} / "
            "{{month±N:YYYY-MM}} / {{day±N:YYYY-MM-DD}}。"
        ),
    },
    "metricsAndImages": {
        "metrics": (
            "MetricDef.mode 可选 window_agg / latest / at_bucket"
            "（需 table 与 key）或 expr（派生指标，需 expr，"
            "通过 {指标名} 引用其他指标，依赖自动拓扑排序）。"
        ),
        "embeddedImages": (
            "正文 image / inlineImage 节点的 attrs.src 支持两种方式："
            "1) 携带 Bearer Token 直接向 /api/v1/platform/report-assets:upload "
            "POST 原始 PNG/JPEG/GIF/WEBP 二进制（≤5 MB）取回 asset_key；"
            "2) 直接写入受控 data:image/<type>;base64,... 数据地址。"
        ),
    },
    "versionAndAsyncFlows": {
        "validatePreviewLatest": (
            "保存前先调 reports.validate 校验结构与引用；保存后用 "
            "reports.preview_template 按报告期试算；查最新成功报告摘要"
            "（大屏 report-view 同口径）用 reports.read_latest_render。"
        ),
        "optimisticLock": (
            "reports.update_template、update_schedule 与 update_api_connection "
            "必须传当前 expected_version，409 冲突时重读合并。"
        ),
        "wordImport": (
            "Word 导入分三步：1) reports.issue_upload_ticket 拿凭证（返回 "
            "url、fields 与 object_key）；2) 向 url 发送 multipart/form-data "
            "HTTP POST 上传 .docx（先写 fields 全部键值，最后放 file 字段）；"
            "3) 用 object_key 与 idempotency_key 调 "
            "reports.import_document，再用 reports.read_render 轮询。"
        ),
        "render": (
            "reports.start_render 需 idempotency_key，返回任务 ID 后"
            "用 reports.read_render 轮询（成品 .docx 经前端或直链下载）。"
        ),
    },
}


def tools_manual() -> dict[str, object]:
    """返回全部 5 个常驻 MCP 工具的完整使用说明与通用约定。"""
    return dict(_TOOLS_MANUAL_BASE)


def collection_manual() -> dict[str, object]:
    """返回数据采集协议参数、寻址语法与证书/导入/向量操作细节。"""
    return {
        "topic": "collection",
        "summary": (
            "OPC UA / Modbus TCP / 西门子 S7 / HTTP 数据源 options_json 键"
            "（所有键值均为字符串，最多 32 项）、寻址语法、TLS 证书与向量索引"
        ),
        "protocols": {
            "opcua": _OPCUA_PROTOCOL,
            "modbus_tcp": _MODBUS_PROTOCOL,
            "s7": _S7_PROTOCOL,
            "http": {
                "endpoint": (
                    "不含凭据的 http(s):// URL，禁云元数据/链路本地地址。"
                ),
                "addressSyntax": (
                    "RFC 6901 JSON Pointer（如 /data/temp 或 /items/0/val），"
                    "取根值写 $。HTTP 仅支持轮询，不支持 browse 与写值。"
                ),
                "optionsJsonSchema": HttpOptions.model_json_schema(),
                "secretRule": (
                    "所有密钥/口令/Bearer/API Key/client_secret 必须放顶层 "
                    "credential（账号/client_id 放 username），严禁放进 "
                    "options_json、headers_json、query_json 或 URL。"
                ),
            },
        },
        "pointIdentityAndImport": _POINT_IDENTITY_AND_IMPORT,
    }


def ledger_manual() -> dict[str, object]:
    """返回数据台账、列公式语法、人工修正与回填重算的完整细节。"""
    return dict(_LEDGER_MANUAL)


def modeling_manual() -> dict[str, object]:
    """返回分析建模、工作流图契约、开放推理与持久命令回执细节。"""
    return dict(_MODELING_MANUAL)


def reports_manual() -> dict[str, object]:
    """返回报告模板 AST、业务节点精确属性、采集/API 来源与生成流程。"""
    return {
        "topic": "reports",
        "summary": (
            "报告模板 doc_json 全部节点与 metricRef/condText 精确 attrs、"
            "DataNodeSpec 契约、采集/在线 API 来源与探测、Word 导入与定时生成"
        ),
        "documentNodes": {
            "structure": (
                "doc_json 根节点为 type='doc'；支持块节点 "
                "heading(attrs.level 1..6)、paragraph(attrs.textAlign)、"
                "table(tableRow/tableHeader/tableCell)、bulletList、"
                "orderedList、taskList/taskItem、blockquote、callout、"
                "codeBlock、horizontalRule、pageBreak、toc、image、"
                "dsTable、dsChart；行内支持 text、hardBreak、inlineImage、"
                "metricRef、condText；marks 支持 bold/italic/underline/"
                "strike/textStyle/highlight/code/link/subscript/superscript。"
            ),
            "businessNodes": {
                "metricRef": {
                    "requiredAttrs": {
                        "expr": (
                            "指标或表达式，如 '{总用电量}' 或 '{本期}-{上期}'"
                        )
                    },
                    "optionalAttrs": {
                        "precision": (
                            "小数位数整数，默认 2；传 null 保留原始精度"
                        ),
                        "unit": "显示单位字符串，留空继承对应 MetricDef.unit",
                    },
                    "warning": (
                        "严禁只传 attrs.metric 而省略 attrs.expr，"
                        "否则渲染为 [数据未配置]。"
                    ),
                },
                "condText": {
                    "requiredAttrs": {
                        "expr": (
                            "条件文本公式表达式，如 "
                            "IF({同比} > 0, '同比增长', '同比下降')"
                        )
                    },
                    "warning": (
                        "condText 仅求值 attrs.expr，"
                        "不读取 when/trueText/falseText。"
                    ),
                },
                "dsTable": (
                    "数据表格，attrs 遵循 DataNodeSpec（table + keys）。"
                ),
                "dsChart": (
                    "数据图表，attrs 遵循 DataNodeSpec"
                    "（kind + x_axis + series[]）；饼图（kind='pie'）"
                    "不可用 x_axis='time'，图表仅允许数值列。"
                ),
            },
            "dataNodeAttrsSchema": data_node_spec_schema(),
        },
        **_REPORTS_API_AND_FLOWS,
    }

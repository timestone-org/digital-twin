"""工具总手册与采集、台账、建模、空调、报告领域专题手册。"""

from collectwire.http import HttpOptions
from platform_server.apps.report.services.document import (
    data_node_spec_schema,
)

_TOOLS_MANUAL_BASE: dict[str, object] = {  # 常驻工具总手册基础内容
    "topic": "tools",
    "summary": (
        "全部 5 个平台 MCP 工具的参数细节、返回格式、"
        "错误处理、恢复策略与专题检索入口"
    ),
    "recommendedFlow": [
        (
            "1. 先调用 platform_discover({}) 列全部 12 个功能组与"
            " 9 份专题手册，或用 search 按业务词检索。"
        ),
        (
            "2. 执行前先调用 platform_describe：operation 查接口入参"
            "与前置契约（include_output=true 看返回结构）；"
            "module_type/node_id 查大屏模块；topic 查专题。"
        ),
        (
            "3. 只读查询、预检、试算与推理走 platform_read；"
            "创建/修改/删除/发布走 platform_write；"
            "大屏草稿与候选修改截图诊断走 dashboard_preview。"
        ),
    ],
    "tools": {
        "platform_discover": {
            "purpose": ("发现可用功能组、操作、大屏模块、常驻工具与专题手册。"),
            "parameters": {
                "group": (
                    "可选。留空列全部分组与专题；可填 12 个业务分组名，"
                    "或 modules / tools / topics。"
                ),
                "search": (
                    "可选。中文业务词或英文操作名关键词（忽略大小写）。"
                ),
            },
            "examples": [
                {"name": "platform_discover", "arguments": {}},
                {
                    "name": "platform_discover",
                    "arguments": {"group": "effects"},
                },
                {"name": "platform_discover", "arguments": {"search": "特效"}},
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
                    "已登记操作名，返回 path/query/body/recovery/权限。"
                ),
                "module_type": (
                    "大屏模块类型，返回配置字段、槽位、外观与示例。"
                ),
                "node_id": ("画布节点 UUID，按真实模块附带当前配置与绑定值。"),
                "topic": (
                    "专题名：tools / collection / ledger / modeling / "
                    "reports / dashboard_appearance / model_effects / "
                    "bindings / workflows。"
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
            "purpose": "执行只读查询及无副作用预检、导出、试算与推理。",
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
                    "（支持 set_config 顶层合并与 patch_config 嵌套修补）。"
                ),
                "sample_values": (
                    "可选，模拟实时点位读数映射（node_key -> 值，≤500 项），"
                    "用于预览开关量颜色、阈值告警等动态展示，不连接现场实时流。"
                ),
                "focus_node_id": (
                    "可选，按渲染后 DOM 裁切单节点；probe_bindings 必填。"
                ),
                "diagnostics": (
                    "true 时输出越界、疑似遮挡、文本溢出与素材失败诊断。"
                ),
                "probe_bindings": (
                    "true 时按账号权限核对目标节点前 8 项绑定的最新样本。"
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
            "version_guarded": "带 expected_version，409 时先重读再合并。",
            "verify_before_retry": "无重放保证，丢包先查询业务状态。",
        },
    },
    "exclusions": (
        "现场下发写值（:write）、/internal/*、探针、匿名公开面、"
        "AI 供应商凭据与 OAuth、已停用历史部署密钥、"
        "以及原始二进制文件下载均不在 MCP 目录内。"
    ),
}

_OPCUA_PROTOCOL: dict[str, object] = {  # OPC UA 协议配置手册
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

_MODBUS_PROTOCOL: dict[str, object] = {  # Modbus TCP 协议配置手册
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
        "max_registers_per_request": ("单次读寄存器数 1..120（默认 '120'）。"),
        "max_bits_per_request": "单次读位数 1..512（默认 '512'）。",
        "max_requests_per_cycle": "每周期最大请求数 1..8（默认 '2'）。",
    },
}

_S7_PROTOCOL: dict[str, object] = {  # S7 协议配置手册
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

_POINT_IDENTITY_AND_IMPORT: dict[str, object] = {  # 点位标识与导入说明
    "nodeKey": "{source_id}:{code}；code 不可改，address 可改。",
    "importPoints": (
        "collection.import_points 每批最多 200 条、整批原子，"
        "需 idempotency_key；空白字段不改，明确 0/false 生效。"
    ),
    "historyAggregation": (
        "point-histories:aggregate 需双向有界时间窗；"
        "aggregate 可选 avg/max/min/sum/count，累积量建议用 max。"
    ),
}

_LEDGER_MANUAL: dict[str, object] = {  # 台账领域专题手册
    "topic": "ledger",
    "summary": (
        "台账建表建列、公式语法、values 字典键、"
        "人工修正、历史回填、重算与公共公式库"
    ),
    "valuesFormat": (
        "ledger.create_record / update_record / put_overrides / "
        "preview_formula 的 values 为 {<列 key>: <值>} 字典；"
        "先调 ledger.list_columns 获取各列 key 与类型，"
        "未定义键会被丢弃。"
    ),
    "formulas": {
        "functionsDiscovery": (
            "先调 ledger.list_formula_functions 获取内置函数与签名。"
        ),
        "validation": (
            "创建/修改公式列前，先用 ledger.validate_formula "
            "校验语法与依赖环，用 ledger.preview_formula 试算。"
        ),
        "library": (
            "公共公式库用 ledger.list_formulas / create_formula，"
            "反查用 list_formula_usages，恢复用 restore_formula；"
            "模型公式走 modeling.register_formula / "
            "create_model_binding。"
        ),
        "datasetKey": (
            "大屏绑定或跨表引用台账列时使用 ds:{台账 code}:{列 key}。"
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
    },
}

_MODELING_MANUAL: dict[str, object] = {  # 分析建模与空调专题手册
    "topic": "modeling",
    "summary": (
        "算子参数 Schema、模板/实例配置、能管 BDM 目录、"
        "开放推理签名、持久命令回执与空调预测参数"
    ),
    "graphAndConfigDiscovery": {
        "operators": (
            "先调 modeling.list_operators 获取全部算子 code、"
            "输入/输出端口契约（如 frame@v1）与 params_schema，"
            "按其构造 GraphNode.config。"
        ),
        "templatesAndInstances": (
            "基于模板配置时，先调 modeling.get_template_configuration "
            "或 modeling.get_instance_configuration 获取参数 Schema，"
            "再提交 create_instance / configure_instance / "
            "create_workflow_from_template。"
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
        ),
        "openModels": (
            "调用 predict_open_model / detect_open_model / "
            "calculate_open_model 前，先调 "
            "modeling.get_open_model_signature 查输入/输出字段清单。"
        ),
        "durableCommands": (
            "modeling 写操作多为持久命令（durable_command）："
            "必填 idempotency_key；丢包或 409 进行中时，用同键查 "
            "modeling.find_command 或按 command_id 查 get_command。"
        ),
    },
    "hvacEquipmentGuidance": {
        "dataBindings": (
            "先调 equipment.list_datasets 查数据集名（如 raw_minute），"
            "再调 equipment.list_source_objects 查外库视图名，"
            "最后 put_ac_data_binding / put_metric_limits / "
            "put_compliance_policy。"
        ),
        "startupExclusions": (
            "先调 equipment.list_startup_episodes 获取 started_at"
            "（ISO-8601），原样填入 put/delete_startup_exclusion 路径。"
        ),
        "predictReadings": (
            "equipment.predict_with_ac_model 与 recommend_with_ac_model "
            "的 readings 为 {<空调 serial>: <PredictReadingsIn>} 映射；"
            "可先用 equipment.read_live_readings 读当前各机组实测值。"
        ),
    },
}

_REPORTS_API_AND_FLOWS: dict[str, object] = {  # 报告数据源与流程说明
    "apiSourcesAndValidation": {
        "runtimeSettings": (
            "先调 reports.read_report_runtime_settings 获取业务时区、"
            "定时开关与已授权的 api_connections 编码。"
        ),
        "apiReference": (
            "在模板 api_sources 定义数据源 code 后，"
            "指标与图表/表格节点可通过 table='api:{code}' 引用；"
            "query 为发往目标连接的查询参数键值对。"
        ),
        "validateAndPreview": (
            "保存前先调 reports.validate 校验文档与指标依赖；"
            "保存后可用 reports.preview_template 按报告期试算节点。"
        ),
    },
    "versionAndAsyncFlows": {
        "optimisticLock": (
            "reports.update_template 与 update_schedule 必须传当前 "
            "expected_version，409 冲突时重读合并。"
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
            "用 reports.read_render 轮询（产物需经前端或直链下载）。"
        ),
    },
}


def tools_manual() -> dict[str, object]:
    """返回全部 5 个常驻 MCP 工具的完整使用说明与通用约定。"""
    return dict(_TOOLS_MANUAL_BASE)


def collection_manual() -> dict[str, object]:
    """返回数据采集协议参数、寻址语法与证书/导入操作细节。"""
    return {
        "topic": "collection",
        "summary": (
            "OPC UA / Modbus TCP / 西门子 S7 / HTTP 数据源 options_json 键、"
            "点位寻址语法、TLS 证书与批量导入规则"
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
    """返回数据台账、列公式、人工修正与回填重算的完整细节。"""
    return dict(_LEDGER_MANUAL)


def modeling_manual() -> dict[str, object]:
    """返回分析建模、工作流图配置、开放推理与空调预测细节。"""
    return dict(_MODELING_MANUAL)


def reports_manual() -> dict[str, object]:
    """返回报告模板 AST、业务节点、第三方 API 连接与导入/生成流程。"""
    return {
        "topic": "reports",
        "summary": (
            "报告模板 doc_json 业务节点、DataNodeSpec 属性契约、"
            "第三方业务 API 连接、Word 导入与定时生成细节"
        ),
        "documentNodes": {
            "structure": (
                "doc_json 为根节点 type='doc' 的树，常规块含 heading、"
                "paragraph、table、bulletList、orderedList、pageBreak。"
            ),
            "businessNodes": {
                "metricRef": "内联数字引用，attrs 填 metric 名或 expr。",
                "condText": "条件文本，按指标条件动态展示文案。",
                "dsTable": "台账/API 数据表，attrs 遵循 DataNodeSpec。",
                "dsChart": "台账/API 图表，attrs 遵循 DataNodeSpec。",
            },
            "dataNodeAttrsSchema": data_node_spec_schema(),
        },
        **_REPORTS_API_AND_FLOWS,
    }

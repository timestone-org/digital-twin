"""为含自由 JSON 字段、前置查询或多步流程的操作附带精准调用指引。"""

_GUIDE_ENTRIES: dict[str, dict[str, object]] = {  # 领域调用指引条目
    "collection_source": {
        "topic": "collection",
        "usage": (
            "options_json 随 protocol 变化：opcua 用 security_mode/"
            "security_policy/server_certificate_sha256；modbus_tcp 用 "
            "device_id/byte_order/word_order；s7 用 plc_model/connection_mode/"
            "rack/slot/tsap；http 遵循 HttpOptions 契约，"
            "且密钥只能放顶层 credential。"
        ),
        "prerequisites": [
            "collection.discover_certificate",
            "collection.get_client_certificate",
        ],
    },
    "collection_points": {
        "topic": "collection",
        "usage": (
            "address 随 protocol 变化：opcua 为 NodeId（ns=2;s=Temp1）；"
            "modbus_tcp 为 area:offset:kind（holding:0:float32）；"
            "s7 为 area:offset:kind（DB10:0:float32 或 DB10:4.0:bool）；"
            "http 为 RFC 6901 JSON Pointer（/data/temp 或 $）。"
        ),
        "prerequisites": ["collection.list_sources"],
    },
    "ledger_values": {
        "topic": "ledger",
        "usage": (
            "values 为 {<列 key>: <值>} 字典；先调 ledger.list_columns "
            "确认有效列 key 与类型，未定义的键会被服务端丢弃。"
        ),
        "prerequisites": ["ledger.list_columns"],
    },
    "ledger_formula": {
        "topic": "ledger",
        "usage": (
            "先调 ledger.list_formula_functions 查可用函数；保存公式列前"
            "先调 ledger.validate_formula 与 preview_formula 校验试算。"
        ),
        "prerequisites": [
            "ledger.list_columns",
            "ledger.list_formula_functions",
        ],
    },
    "hvac_predict": {
        "topic": "modeling",
        "usage": (
            "readings 为 {<空调 serial>: <PredictReadingsIn>} 映射；"
            "先调 equipment.read_live_readings 获取房间当前各机组读数。"
        ),
        "prerequisites": [
            "equipment.get_ac_model",
            "equipment.read_live_readings",
        ],
    },
    "hvac_binding": {
        "topic": "modeling",
        "usage": (
            "先调 equipment.list_datasets 与 list_source_objects "
            "确认数据集标识与可用外部 EMS 视图名。"
        ),
        "prerequisites": [
            "equipment.list_datasets",
            "equipment.list_source_objects",
        ],
    },
    "hvac_exclusion": {
        "topic": "modeling",
        "usage": (
            "路径参数 started_at 须为 ISO-8601 时间戳"
            "（如 2026-12-01T08:00:00Z 或带偏移），取自 list_startup_episodes。"
        ),
        "prerequisites": ["equipment.list_startup_episodes"],
    },
    "modeling_graph": {
        "topic": "modeling",
        "usage": (
            "GraphNode.config 按算子 params_schema 构造，先调 "
            "modeling.list_operators 查算子与端口契约；"
            "能管取数算子先查 modeling-bdm-* 目录。"
        ),
        "prerequisites": [
            "modeling.list_operators",
            "modeling.get_bdm_capabilities",
        ],
    },
    "modeling_instance": {
        "topic": "modeling",
        "usage": (
            "ModelingConfiguration.nodes 的键与字段 Schema "
            "先通过 get_template_configuration 或 "
            "get_instance_configuration 读取。"
        ),
        "prerequisites": [
            "modeling.get_template_configuration",
            "modeling.get_instance_configuration",
        ],
    },
    "modeling_open": {
        "topic": "modeling",
        "usage": (
            "调用预测、异常检测或规则计算前，先调 "
            "modeling.get_open_model_signature 获取精确输入字段与类型。"
        ),
        "prerequisites": ["modeling.get_open_model_signature"],
    },
    "assets_upload": {
        "topic": "model_effects",
        "usage": (
            "直传分三步：先申请凭证（presign / presign_replacement），"
            "再向返回的 url 执行 multipart/form-data HTTP POST（先原样附加 "
            "fields 中每个字段，最后附加 file 表单字段），"
            "最后调用 finalize 或 replace_asset 确认。"
        ),
        "prerequisites": ["assets.list_kinds"],
    },
    "project_style": {
        "topic": "dashboard_appearance",
        "usage": (
            "theme_json.__base 选内置主题 id；brand_json 支持 "
            "productName / logoUrl / footerNote；主题 tokens 覆盖 CSS 变量。"
        ),
        "prerequisites": [],
    },
    "report_template": {
        "topic": "reports",
        "usage": (
            "doc_json 支持 metricRef / condText / dsTable / dsChart "
            "四类业务节点（dsTable/dsChart 的 attrs 见 reports 专题的 "
            "DataNodeSpec）；第三方 API 编码先查 read_report_runtime_settings。"
        ),
        "prerequisites": [
            "reports.read_report_runtime_settings",
            "reports.validate",
        ],
    },
    "report_import": {
        "topic": "reports",
        "usage": (
            "Word 导入分三步：issue_upload_ticket 拿凭证 → 向返回的 url 执行 "
            "multipart/form-data HTTP POST（先附 fields，最后附 file）上传 "
            ".docx → import_document 提交任务并轮询 reports.read_render。"
        ),
        "prerequisites": ["reports.issue_upload_ticket"],
    },
}

_OP_TO_GUIDE: dict[str, str] = {  # 操作名到指引条目的映射
    "collection.create_source": "collection_source",
    "collection.update_source": "collection_source",
    "collection.create_points": "collection_points",
    "collection.import_points": "collection_points",
    "collection.aggregate_history": "collection_points",
    "ledger.create_record": "ledger_values",
    "ledger.update_record": "ledger_values",
    "ledger.put_overrides": "ledger_values",
    "ledger.preview_formula": "ledger_values",
    "ledger.create_column": "ledger_formula",
    "ledger.update_column": "ledger_formula",
    "equipment.predict_with_ac_model": "hvac_predict",
    "equipment.recommend_with_ac_model": "hvac_predict",
    "equipment.put_ac_data_binding": "hvac_binding",
    "equipment.put_startup_exclusion": "hvac_exclusion",
    "equipment.delete_startup_exclusion": "hvac_exclusion",
    "modeling.create_pipeline": "modeling_graph",
    "modeling.update_pipeline": "modeling_graph",
    "modeling.validate_pipeline": "modeling_graph",
    "modeling.import_pipeline": "modeling_graph",
    "modeling.inspect_import": "modeling_graph",
    "modeling.create_instance": "modeling_instance",
    "modeling.configure_instance": "modeling_instance",
    "modeling.predict_open_model": "modeling_open",
    "modeling.detect_open_model": "modeling_open",
    "modeling.calculate_open_model": "modeling_open",
    "assets.presign": "assets_upload",
    "assets.finalize": "assets_upload",
    "assets.presign_replacement": "assets_upload",
    "assets.replace_asset": "assets_upload",
    "projects.create_project": "project_style",
    "projects.update_project": "project_style",
    "projects.create_theme": "project_style",
    "projects.update_theme": "project_style",
    "reports.create_template": "report_template",
    "reports.update_template": "report_template",
    "reports.validate": "report_template",
    "reports.preview_template": "report_template",
    "reports.issue_upload_ticket": "report_import",
    "reports.import_document": "report_import",
}


def usage_guide_for(name: str) -> dict[str, object] | None:
    """按操作名返回自由字段、前置调用与专题手册指针。Args: name。"""
    if name.startswith("runtime_params.") and not name.startswith(
        "runtime_params.list_"
    ):
        domain = (
            name.split(".", 1)[1].removeprefix("update_").removeprefix("reset_")
        )
        reader = f"runtime_params.list_{domain}"
        return {
            "usage": (
                f"先调 {reader} 读取该域全部合法 section 名、参数 key、"
                "类型、取值范围与当前值，再按返回结构填写 section 与 values。"
            ),
            "prerequisites": [reader],
            "manual": {
                "name": "platform_describe",
                "arguments": {"topic": "workflows"},
            },
        }
    guide_key = _OP_TO_GUIDE.get(name)
    if guide_key is None:
        return None
    entry = _GUIDE_ENTRIES[guide_key]
    return {
        "usage": entry["usage"],
        "prerequisites": entry["prerequisites"],
        "manual": {
            "name": "platform_describe",
            "arguments": {"topic": entry["topic"]},
        },
    }

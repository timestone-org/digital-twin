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
        "topic": "equipment",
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
        "topic": "equipment",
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
        "topic": "equipment",
        "usage": (
            "路径参数 started_at 须为 ISO-8601 时间戳，推荐使用 UTC Z 后缀"
            "（如 2026-12-01T00:00:00Z，避免 + 号在 URL 中被转成空格），"
            "取自 list_startup_episodes 或 list_shutdown_episodes。"
        ),
        "prerequisites": [
            "equipment.list_startup_episodes",
            "equipment.list_shutdown_episodes",
        ],
    },
    "modeling_graph": {
        "topic": "modeling",
        "usage": (
            "GraphNode.config 按算子 config_schema 构造，先调 "
            "modeling.list_operators 查算子与端口契约；使用 observations 须设 "
            "format_version='1.1'；能管取数算子先查 modeling-bdm-* 目录。"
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
            "doc_json 支持 metricRef/condText（均须填 attrs.expr）与 "
            "dsTable/dsChart（见 reports 专题 DataNodeSpec）；支持台账、"
            "collect_sources（collect:<code>）与 api_sources（api:<code>）；"
            "第三方连接编码先查 reports.list_api_connections。"
        ),
        "prerequisites": [
            "reports.list_api_connections",
            "reports.validate",
        ],
    },
    "report_api_connection": {
        "topic": "reports",
        "usage": (
            "认证凭据必须填顶层 credential，严禁写进 headers/query/body；"
            "update_api_connection 须带 expected_version；配置期可用 "
            "reports.probe_api_source 一键探测接口字段。"
        ),
        "prerequisites": ["reports.list_api_connections"],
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
    "opcua_instance": {
        "topic": "opcua",
        "usage": (
            "建实例前先调 opcua.get_port_pool 查可用端口；修改端点路径、"
            "安全策略、命名空间 URI 等待重启字段后需调 "
            "opcua.restart_instance 生效。"
        ),
        "prerequisites": ["opcua.get_port_pool"],
    },
    "opcua_node": {
        "topic": "opcua",
        "usage": (
            "命名空间固定为 2；numeric 标识须为正整数无前导零，"
            "string 保留原文；支持 7 种数据类型且浮点仅接受有限值；"
            "写值需 opcua:operate 与 idempotency_key。"
        ),
        "prerequisites": ["opcua.list_instances"],
    },
    "opcua_params": {
        "topic": "opcua",
        "usage": "先调 opcua.list_runtime_params 读取合法参数键与取值范围。",
        "prerequisites": ["opcua.list_runtime_params"],
    },
    "hierarchy_project": {
        "topic": "hierarchy",
        "usage": (
            "save_project 与 restore_project 须传当前 revision 乐观版本，"
            "409 冲突时先调 hierarchy.get_project 重读。"
        ),
        "prerequisites": ["hierarchy.get_capabilities"],
    },
    "collection_embeddings": {
        "topic": "collection",
        "usage": (
            "read_point_embeddings 查语义索引进度与向量数，"
            "rebuild_point_embeddings 触发重建（必填 idempotency_key）；"
            "无 AI 部署时边缘返回 404，可用 collection.list_matches 传 "
            "semantic=false 降级为纯关键词检索。"
        ),
        "prerequisites": ["collection.read_point_embeddings"],
    },
    "hvac_backfill": {
        "topic": "equipment",
        "usage": (
            "使用当前生效房间模型补全历史开/关机事件预测（必填 "
            "idempotency_key），提交后轮询 list_*_prediction_backfills，"
            "误差对比摘要查 get_*_prediction_summary。"
        ),
        "prerequisites": ["equipment.list_ac_models"],
    },
    "effect_plugin_lifecycle": {
        "topic": "model_effects",
        "usage": (
            "删除插件前先调 effects.list_plugin_references 核对引用；"
            "upload_plugin_thumbnail 支持上传自定义封面。"
        ),
        "prerequisites": ["effects.list_plugin_references"],
    },
    "template_instantiate": {
        "topic": "dashboard_appearance",
        "usage": (
            "按模板新建大屏时，interaction_node_map 可选覆盖联动规则中的"
            "节点映射；先调 projects.list_templates 查模板 ID。"
        ),
        "prerequisites": ["projects.list_templates"],
    },
    "report_latest": {
        "topic": "reports",
        "usage": (
            "读取指定模板最近一次成功渲染的摘要（大屏 report-view 同口径），"
            "仅需 report:view 权限。"
        ),
        "prerequisites": ["reports.list_templates"],
    },
    "opcua_security": {
        "topic": "opcua",
        "usage": (
            "create_credential 仅在创建响应中返回一次明文密码；"
            "add_trusted_certificate 传入 X509 PEM 文本证书。"
        ),
        "prerequisites": ["opcua.list_instances"],
    },
    "knowledge_base": {
        "topic": "knowledge",
        "usage": (
            "retrieval_strategy 与检索/问答的 strategy 可选 "
            "naive / hybrid（默认）/ agentic；经 MCP 同步检索与问答受 "
            "16 秒网关超时预算约束。"
        ),
        "prerequisites": ["knowledge.get_capabilities"],
    },
    "knowledge_reembedding": {
        "topic": "knowledge",
        "usage": (
            "启动整库重嵌前先调 knowledge.preview_reembedding 评估文档与块量，"
            "start_reembedding 必填 idempotency_key，提交后轮询 "
            "knowledge.get_reembedding。"
        ),
        "prerequisites": ["knowledge.preview_reembedding"],
    },
    "knowledge_source": {
        "topic": "knowledge",
        "usage": (
            "平台来源 kind='platform'，config 遵循 PlatformSourceConfig"
            "（path 以单斜杠 '/' 开头、可选 id_field / title_field / "
            "page_param / size_param）；新增前先调 knowledge.preview_source。"
        ),
        "prerequisites": ["knowledge.preview_source"],
    },
    "knowledge_upload": {
        "topic": "knowledge",
        "usage": (
            "文档上传分三步：issue_upload_ticket 拿直传凭证 → 向 url 发 "
            "multipart/form-data HTTP POST（先附 fields，最后附 file）→ "
            "register_document 确认入库触发解析。"
        ),
        "prerequisites": ["knowledge.issue_upload_ticket"],
    },
    "knowledge_params": {
        "topic": "knowledge",
        "usage": "先调 knowledge.list_runtime_params 读取合法参数键与范围。",
        "prerequisites": ["knowledge.list_runtime_params"],
    },
    "assistant_workflow": {
        "topic": "knowledge",
        "usage": (
            "generate_workflow_proposal 依据自然语言与现有图上下文生成"
            "可校验的建模工作流建议，需 modeling:view 与 modeling:manage 权限。"
        ),
        "prerequisites": ["assistant.get_capabilities"],
    },
    "assistant_params": {
        "topic": "knowledge",
        "usage": "先调 assistant.list_runtime_params 读取合法参数键与范围。",
        "prerequisites": ["assistant.list_runtime_params"],
    },
}

_OP_TO_GUIDE: dict[str, str] = {  # 操作名到指引条目的映射
    "collection.create_source": "collection_source",
    "collection.update_source": "collection_source",
    "collection.create_points": "collection_points",
    "collection.import_points": "collection_points",
    "collection.aggregate_history": "collection_points",
    "collection.read_point_embeddings": "collection_embeddings",
    "collection.rebuild_point_embeddings": "collection_embeddings",
    "ledger.create_record": "ledger_values",
    "ledger.update_record": "ledger_values",
    "ledger.put_overrides": "ledger_values",
    "ledger.preview_formula": "ledger_values",
    "ledger.create_column": "ledger_formula",
    "ledger.update_column": "ledger_formula",
    "equipment.predict_with_ac_model": "hvac_predict",
    "equipment.predict_shutdown_loss": "hvac_predict",
    "equipment.recommend_with_ac_model": "hvac_predict",
    "equipment.put_ac_data_binding": "hvac_binding",
    "equipment.put_startup_exclusion": "hvac_exclusion",
    "equipment.delete_startup_exclusion": "hvac_exclusion",
    "equipment.put_shutdown_exclusion": "hvac_exclusion",
    "equipment.delete_shutdown_exclusion": "hvac_exclusion",
    "equipment.backfill_startup_predictions": "hvac_backfill",
    "equipment.backfill_shutdown_predictions": "hvac_backfill",
    "equipment.get_startup_prediction_summary": "hvac_backfill",
    "equipment.get_shutdown_prediction_summary": "hvac_backfill",
    "effects.delete_plugin": "effect_plugin_lifecycle",
    "effects.upload_plugin_thumbnail": "effect_plugin_lifecycle",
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
    "projects.instantiate_template": "template_instantiate",
    "reports.create_template": "report_template",
    "reports.update_template": "report_template",
    "reports.validate": "report_template",
    "reports.preview_template": "report_template",
    "reports.create_api_connection": "report_api_connection",
    "reports.update_api_connection": "report_api_connection",
    "reports.probe_api_source": "report_api_connection",
    "reports.read_latest_render": "report_latest",
    "reports.issue_upload_ticket": "report_import",
    "reports.import_document": "report_import",
    "opcua.create_instance": "opcua_instance",
    "opcua.update_instance": "opcua_instance",
    "opcua.create_node": "opcua_node",
    "opcua.update_node": "opcua_node",
    "opcua.write_node_value": "opcua_node",
    "opcua.create_credential": "opcua_security",
    "opcua.add_trusted_certificate": "opcua_security",
    "opcua.update_runtime_params": "opcua_params",
    "opcua.reset_runtime_params": "opcua_params",
    "hierarchy.create_project": "hierarchy_project",
    "hierarchy.save_project": "hierarchy_project",
    "hierarchy.restore_project": "hierarchy_project",
    "knowledge.create_base": "knowledge_base",
    "knowledge.search_base": "knowledge_base",
    "knowledge.ask_base": "knowledge_base",
    "knowledge.add_source": "knowledge_source",
    "knowledge.update_source": "knowledge_source",
    "knowledge.preview_source": "knowledge_source",
    "knowledge.sync_source": "knowledge_source",
    "knowledge.issue_upload_ticket": "knowledge_upload",
    "knowledge.register_document": "knowledge_upload",
    "knowledge.start_reembedding": "knowledge_reembedding",
    "knowledge.update_runtime_params": "knowledge_params",
    "knowledge.reset_runtime_params": "knowledge_params",
    "assistant.generate_workflow_proposal": "assistant_workflow",
    "assistant.update_runtime_params": "assistant_params",
    "assistant.reset_runtime_params": "assistant_params",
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

"""空调、调用者自检与同网关跨服务（OPC UA / 层级图 / 知识库）专题手册。"""

from collections.abc import Mapping

from lib.auth import CallerContext

_EQUIPMENT_MANUAL: dict[str, object] = {  # 空调设备与开关机预测专题手册
    "topic": "equipment",
    "summary": (
        "车间/房间/空调台账、外部 EMS 19 指标绑定、两季达标策略、"
        "开关机事件批次与人工排除、历史预测对比补全、工作流绑定与 OPC UA 下发"
    ),
    "spaceAndUnits": {
        "hierarchy": (
            "固定两级空间树：车间（workshop）→ 房间（room）→ 空调（ac_unit）；"
            "新增空调前必须先建车间和房间，空调序号 serial 全场唯一；"
            "批量调整所属房间用 equipment.relocate_ac_units。"
        ),
        "deleteGuards": ("删除不级联：车间含房间或房间含空调时返回 409。"),
    },
    "emsDataAndCompliance": {
        "datasetsAndViews": (
            "先调 equipment.list_datasets 查数据集标识（当前为 raw_minute），"
            "再调 equipment.list_source_objects 查外部 EMS 库列形状匹配的视图，"
            "最后用 equipment.put_ac_data_binding 绑定；"
            "外库测点 NULL 原样透出不补零。"
        ),
        "limitsAndSeasons": (
            "equipment.put_metric_limits 为覆盖式设置（单边 null 表示该侧不限，"
            "两端均空表示清除）；两季达标口径用 "
            "equipment.put_compliance_policy 配夏/冬日期区间与指标上下限。"
        ),
        "liveReadings": (
            "equipment.read_live_readings 读取同房各空调当前实测读数；"
            "历史明细与序列用 list_raw_samples / list_raw_series（游标分页）。"
        ),
    },
    "startupAndShutdownEvents": {
        "batchesAndEpisodes": (
            "开机与关机事件各自维护独立批次与组合覆盖度："
            "list_startup_batches / rebuild_startup_batches / "
            "list_startup_episodes，以及 list_shutdown_batches / "
            "rebuild_shutdown_batches / list_shutdown_episodes"
            "（均支持按 running_set、outcome、时间区间过滤）。"
        ),
        "manualExclusions": (
            "人工排除开机/关机事件使用 put/delete_startup_exclusion 与 "
            "put/delete_shutdown_exclusion；路径参数 started_at 强烈建议使用 "
            "UTC Z 后缀（如 2026-12-01T00:00:00Z），"
            "避免 URL 中的 + 号被转成空格。"
        ),
        "predictionBackfillAndComparison": (
            "查询历史/线上预测误差对比摘要用 get_startup_prediction_summary 与 "
            "get_shutdown_prediction_summary；使用当前生效模型补全历史预测用 "
            "backfill_startup_predictions / backfill_shutdown_predictions"
            "（必填 idempotency_key），进度查 list_*_prediction_backfills。"
        ),
    },
    "modelsWorkflowsAndPublication": {
        "purposesAndWorkflows": (
            "equipment.create_ac_model 创建房间预测配置时可指定用途"
            "（startup / shutdown / both）；先查 "
            "equipment.get_workflow_candidates（需 ac:view 与 "
            "modeling:view），再用 equipment.put_workflow_bindings（需 "
            "ac:manage 与 modeling:publish）绑定基于 hvac_startup_source 或 "
            "hvac_shutdown_source 训练的冻结版本。"
        ),
        "inferenceAndTrend": (
            "开机达标时长试算与推荐用 predict_with_ac_model / "
            "recommend_with_ac_model（readings 为 "
            "{<空调 serial>: <PredictReadingsIn>}）；"
            "关机首次失标试算用 predict_shutdown_loss，若所选冻结版本启用了"
            "关机前 5 分钟趋势特征，实时试算需连续 6 帧同组合实测，"
            "假想工况需显式给定组合与读数。"
        ),
        "trainingScheduleAndAdopt": (
            "周期自学习规则走 get/put_training_schedule；重训触发用 "
            "retrain_ac_model，确认采用候选版本用 adopt_ac_version。"
        ),
        "opcuaPublication": (
            "预测结果下发到上位机用 equipment.put_publication 与 publish_now；"
            "目标 OPC UA 服务端实例与地址空间节点可通过 opcua 分组先创建和查询"
            "（详见 platform_describe(topic='opcua')）。"
        ),
    },
}

_OPCUA_MANUAL: dict[str, object] = {  # OPC UA 服务端专题手册
    "topic": "opcua",
    "summary": (
        "OPC UA 服务端实例与端口池、热生效/待重启档位、地址空间节点与 "
        "7 种数据类型、上位机凭据与 X509 信任证书、在线写值与空调预测下发"
    ),
    "instancesAndLifecycle": {
        "portsAndCreate": (
            "先调 opcua.get_port_pool 查看端口池占用，再用 "
            "opcua.create_instance（必填 idempotency_key）创建实例；"
            "启停与重启走 start_instance / stop_instance / restart_instance。"
        ),
        "effectTiers": (
            "热生效：增删节点、写节点值、修改节点 access_level；"
            "待重启生效（pending_fields 显式标出）：实例名称、端点路径、"
            "安全策略、命名空间 URI、匿名开关，以及节点的 browse_name、"
            "data_type、initial_value。"
        ),
    },
    "addressSpaceAndNodes": {
        "nodeIds": (
            "命名空间索引固定为 2；identifier_kind 支持 string（s=...）与 "
            "numeric（1..4294967295 正整数，无前导零，i=...）；"
            "标识一旦创建不可自动变更，method 节点被显式拒绝。"
        ),
        "dataTypesAndValues": (
            "支持 7 种类型：boolean / int32 / int64 / float / double / "
            "string / byte_string；float/double 仅接受有限数值（拒 NaN/Inf）。"
            "读当前值用 opcua.read_node_value；写值用 opcua.write_node_value"
            "（必填 idempotency_key 且须具备 opcua:operate 权限）。"
            "节点值驻留内存，实例重启回到 initial_value。"
        ),
    },
    "securityAndRuntime": {
        "credentialsAndCerts": (
            "上位机账号池独立于平台账号：create_credential 明文密码仅返回一次；"
            "X509 信任白名单走 list/add/delete_trusted_certificate；"
            "下载服务器公开证书（DER 二进制）请携带 Bearer Token 直接 HTTP GET "
            "/api/v1/opcua/instances/{instance_id}/server-certificates/current。"
        ),
        "sessionsAndParams": (
            "查在线上位机会话用 opcua.list_sessions；调推送运行参数用 "
            "opcua.list_runtime_params / update_runtime_params / "
            "reset_runtime_params。"
        ),
    },
}

_HIERARCHY_MANUAL: dict[str, object] = {  # 计量层级图专题手册
    "topic": "hierarchy",
    "summary": (
        "计量层级图项目创建、图文档（meter/junction/edge）、"
        "乐观版本保存与历史恢复"
    ),
    "documentRules": {
        "elements": (
            "节点类型分为计量节点（meter，带编号/名称/圆内下栏）与汇流点"
            "（junction，组织多上游多下游且不占逻辑层级）；"
            "连接（edge）为有向边，允许多上级但严禁成环。"
        ),
        "concurrency": (
            "hierarchy.save_project 与 hierarchy.restore_project 均携带当前 "
            "revision 乐观版本，409 冲突时先调 hierarchy.get_project 重读。"
        ),
        "workflow": [
            "1. hierarchy.get_capabilities 确认层级图服务已启用及能力限额。",
            "2. hierarchy.create_project（必填 idempotency_key）建项目。",
            "3. hierarchy.get_project 读最新 document 与 revision。",
            (
                "4. hierarchy.save_project 传修改后 document 与当前 "
                "revision 保存。"
            ),
            (
                "5. hierarchy.list_versions 查历史版本，"
                "必要时 restore_project 回退。"
            ),
        ],
    },
}

_KNOWLEDGE_MANUAL: dict[str, object] = {  # 知识库与 AI 助手专题手册
    "topic": "knowledge",
    "summary": (
        "知识库管理、文档三步直传与重解析、平台来源绑定与同步、"
        "整库重嵌、检索问答、以及 AI 助手工作流提案与运行参数"
    ),
    "knowledgeBasesAndDocuments": {
        "retrievalStrategies": (
            "知识库 retrieval_strategy 与检索/问答的 strategy 均支持 "
            "naive / hybrid（默认）/ agentic 三种策略。"
        ),
        "uploadFlow": (
            "上传本地文档分三步：1) knowledge.issue_upload_ticket 申请直传凭证"
            "（返回 url、fields 与 document_id）；2) 向 url 发送 "
            "multipart/form-data POST（先写 fields 全部键值，最后放 file）；"
            "3) knowledge.register_document 确认入库触发解析。"
            "解析失败可调 knowledge.reparse_document 重试。"
        ),
        "platformSources": (
            "knowledge.add_source 的 kind 传 'platform'，config 遵循 "
            "PlatformSourceConfig（path 必填且以单斜杠 '/' 开头，可选 "
            "id_field 默认 row_id、title_field、page_param、size_param）。"
            "新增前先调 knowledge.preview_source 试读首行，手动同步走 "
            "knowledge.sync_source（需 knowledge:write），编辑/解绑走 "
            "knowledge.update_source / knowledge.detach_source。"
        ),
        "searchAskAndChunks": (
            "knowledge.search_base 按策略召回相关块，knowledge.ask_base "
            "返回带引用的答案，knowledge.read_chunk 读取指定块的连续上下文窗口"
            "（最多 8000 字）。"
        ),
        "reembeddings": (
            "切换嵌入模型或维数后，先 knowledge.preview_reembedding 评估影响，"
            "再用 knowledge.start_reembedding（必填 idempotency_key）启动重嵌，"
            "轮询 knowledge.get_reembedding，必要时 cancel_reembedding。"
        ),
    },
    "assistantOperations": {
        "workflowProposal": (
            "assistant.generate_workflow_proposal 可根据自然语言需求生成"
            "可校验的分析建模工作流提案（需 modeling:view 与 modeling:manage "
            "权限，MCP 自动带 Accept: application/json 请求同步 JSON 结果）。"
        ),
        "timeoutBudget": (
            "经 MCP 转发的同步调用受网关单次 16 秒超时预算约束；"
            "复杂问答、大批量来源同步或长时工作流提案若耗时较长请注意收敛范围。"
        ),
        "runtimeParams": (
            "知识库运行参数通过 knowledge.list_runtime_params / "
            "knowledge.update_runtime_params / knowledge.reset_runtime_params "
            "维护；助手运行参数通过 assistant.list_runtime_params / "
            "assistant.update_runtime_params / assistant.reset_runtime_params "
            "维护（查询与修改均需对应 manage 权限）。"
        ),
        "exclusions": (
            "浏览器交互式 SSE 对话推进（:advance）、客户端回执（:receipts）、"
            "写确认弹窗（mcp-writes）及文档原始字节下载不在 MCP 工具目录内。"
        ),
    },
}

_GROUP_PERMISSION_HINTS: dict[str, tuple[str, ...]] = {  # 各分组代表权限码前缀
    "collection": ("collect:", "llm:"),
    "ledger": ("dataset:", "formula:"),
    "equipment": ("ac:",),
    "projects": ("dashboard:",),
    "design": ("dashboard:",),
    "bindings": ("dashboard:",),
    "assets": ("asset:",),
    "effects": ("asset:", "effect_plugin:"),
    "modeling": ("modeling:",),
    "reports": ("report:",),
    "publication": ("dashboard:",),
    "runtime_params": (
        "dashboard:",
        "collect:",
        "dataset:",
        "ac:",
        "modeling:",
        "report:",
    ),
    "opcua": ("opcua:",),
    "hierarchy": ("hierarchy:",),
    "knowledge": ("knowledge:",),
    "assistant": ("assistant:", "modeling:"),
}


def equipment_manual() -> dict[str, object]:
    """返回空调台账、EMS 数据、开关机事件与预测下发专题手册。"""
    return dict(_EQUIPMENT_MANUAL)


def opcua_manual() -> dict[str, object]:
    """返回 OPC UA 服务端实例、节点与证书管理专题手册。"""
    return dict(_OPCUA_MANUAL)


def hierarchy_manual() -> dict[str, object]:
    """返回计量层级图项目与版本管理专题手册。"""
    return dict(_HIERARCHY_MANUAL)


def knowledge_manual() -> dict[str, object]:
    """返回知识库与 AI 助手操作专题手册。"""
    return dict(_KNOWLEDGE_MANUAL)


def caller_manual(
    caller: CallerContext | None,
    service_status: Mapping[str, str],
) -> dict[str, object]:
    """返回当前调用账号的身份、已授予权限码与各分组可访问概览。

    Args: caller, service_status。
    """
    if caller is None:
        return {
            "topic": "caller",
            "summary": "当前调用者身份、权限码清单与同网关服务部署状态",
            "authenticated": False,
            "note": (
                "离线目录模式下无请求上下文；"
                "经 MCP HTTP 入口调用时返回真实身份与权限码。"
            ),
            "serviceStatus": dict(service_status),
        }
    granted = sorted(caller.permissions)
    group_access = {
        group: [
            code
            for code in granted
            if any(code.startswith(prefix) for prefix in prefixes)
        ]
        for group, prefixes in _GROUP_PERMISSION_HINTS.items()
    }
    return {
        "topic": "caller",
        "summary": "当前调用者身份、权限码清单与同网关服务部署状态",
        "authenticated": True,
        "userId": str(caller.user_id),
        "username": caller.username,
        "role": caller.role,
        "permissionCount": len(granted),
        "permissions": granted,
        "groupPermissions": group_access,
        "serviceStatus": dict(service_status),
        "note": (
            "每条操作详情的 authorization.serviceGuards 声明所需权限码；"
            "最终鉴权由边缘网关闸 1 与目标服务闸 2 实时执行。"
        ),
    }

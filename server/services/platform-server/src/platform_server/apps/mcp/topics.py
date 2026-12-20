"""跨操作主题手册：大屏外观特效、三维模型特效、绑定线形与全业务编排。"""

from collections.abc import Mapping
from copy import deepcopy
from typing import Any, Literal, cast

from platform_server.apps.mcp.domain_topics import (
    collection_manual,
    ledger_manual,
    modeling_manual,
    reports_manual,
    tools_manual,
)

TopicName = Literal[
    "tools",
    "collection",
    "ledger",
    "modeling",
    "reports",
    "dashboard_appearance",
    "model_effects",
    "bindings",
    "workflows",
]

TOPIC_SUMMARIES: dict[TopicName, str] = {  # 主题名称与摘要映射
    "tools": (
        "全部 5 个 MCP 工具的参数细节、field 路径语法、outline 过滤、"
        "返回信封、错误恢复策略与能力边界"
    ),
    "collection": (
        "OPC UA / Modbus TCP / HTTP 数据源 options_json 键、"
        "点位寻址语法、TLS 证书与批量导入规则"
    ),
    "ledger": (
        "台账建表建列、公式语法、values 键、"
        "人工修正、历史回填、重算与公共公式库"
    ),
    "modeling": (
        "建模算子参数 Schema、模板/实例配置、能管 BDM 目录、"
        "开放推理签名、持久命令回执与空调预测细节"
    ),
    "reports": (
        "报告模板 doc_json 业务节点、DataNodeSpec 属性契约、"
        "业务 API 连接、Word 导入与定时生成细节"
    ),
    "dashboard_appearance": (
        "项目品牌与主题、大屏主题、画布背景特效、全屏与单卡片边框/辉光/"
        "呼吸/毛玻璃/3D斜切外观、联动规则与网格吸附"
    ),
    "model_effects": (
        "三维特效插件库与 .dtefx.zip 规范、v1/v2 模型特效方案、"
        "twin-view 绑定槽、场景特效、部件脉冲、粒子能量流与素材直传流程"
    ),
    "bindings": (
        "五种大屏数据绑定来源（opcua/static/computed/archive/dataset）"
        "的线形 snake_case 契约与数组槽规则"
    ),
    "workflows": (
        "数据采集、台账与公式库、分析建模与开放推理、"
        "空调数据与预测、大屏特效与报告的端到端配置顺序"
    ),
}

_WIRE_KEY_MAP = {  # 前端到线上的字段名映射
    "nodeKey": "node_key",
    "datasetKey": "dataset_key",
    "fromMs": "from_ms",
    "toMs": "to_ms",
    "lastWindow": "last_window",
}
# 需剔除的内部字段
_INTERNAL_COMPUTE_KEYS = frozenset({"invalidWire", "preservedWire"})


def wire_binding_detail(schema: Mapping[str, Any]) -> dict[str, Any]:
    """将前端 camelCase 绑定取数 Schema 转为后端线上 snake_case 契约。

    Args: schema。
    """
    converted = deepcopy(dict(schema))
    defs: dict[str, dict[str, Any]] = converted["$defs"]
    for entry in defs.values():
        _rename_schema_keys(entry)
    return converted


def wire_compute_schema(schema: Mapping[str, Any]) -> dict[str, Any]:
    """移除仅用于前端兼容往返的私有字段，保留线上 compute_json 契约。

    Args: schema。
    """
    converted = deepcopy(dict(schema))
    props: dict[str, Any] = converted["$defs"]["ComputeSpec"]["properties"]
    for hidden in _INTERNAL_COMPUTE_KEYS:
        props.pop(hidden, None)
    return converted


def _rename_schema_keys(definition: dict[str, Any]) -> None:
    """将模式定义中的字段名转换为线上命名。Args: definition。"""
    props = definition.get("properties")
    if isinstance(props, dict):
        updated_props: dict[str, Any] = {}
        for key, raw_value in cast(dict[str, Any], props).items():
            mapped = _WIRE_KEY_MAP.get(key, key)
            rewritten: Any = raw_value
            if isinstance(raw_value, dict) and isinstance(
                desc := cast(dict[str, Any], raw_value).get("description"), str
            ):
                rewritten = {
                    **cast(dict[str, Any], raw_value),
                    "description": desc.replace("fromMs", "from_ms"),
                }
            updated_props[mapped] = rewritten
        definition["properties"] = updated_props
    required = definition.get("required")
    if isinstance(required, list):
        definition["required"] = [
            _WIRE_KEY_MAP.get(item, item) for item in cast(list[str], required)
        ]


def topic_manual(
    topic: TopicName, authoring: Mapping[str, Any]
) -> dict[str, object]:
    """按主题返回实时同步的完整配置手册。Args: topic, authoring。"""
    static_builders = {
        "tools": tools_manual,
        "collection": collection_manual,
        "ledger": ledger_manual,
        "modeling": modeling_manual,
        "reports": reports_manual,
        "workflows": _workflows_manual,
    }
    if topic in static_builders:
        return static_builders[topic]()
    authoring_builders = {
        "dashboard_appearance": _dashboard_appearance_manual,
        "model_effects": _model_effects_manual,
        "bindings": _bindings_manual,
    }
    return authoring_builders[topic](authoring)


def _appearance_examples() -> dict[str, object]:
    """返回大屏外观配置示例。"""
    return {
        "updateDashboardThemeAndEffects": {
            "name": "platform_write",
            "arguments": {
                "operation": "design.update_dashboard",
                "path": {"dashboard_id": "<大屏 UUID>"},
                "body": {
                    "theme_json": {
                        "__base": "cockpit-glass",
                        "__background": "mesh-dots",
                    },
                    "chrome_json": {
                        "card": {
                            "borderStyle": "glass",
                            "backdropBlur": 12,
                            "borderPulse": True,
                            "borderPulseDuration": 6,
                            "corners": True,
                            "cornerStyle": "bracket",
                            "hoverGlow": True,
                            "digitFont": "ds-digital",
                        }
                    },
                },
            },
        },
        "previewAndApplyNodeCardEffect": {
            "name": "dashboard_preview",
            "arguments": {
                "dashboard_id": "<大屏 UUID>",
                "changes": {
                    "expected_version": 1,
                    "edits": [
                        {
                            "node_id": "<节点 UUID>",
                            "set_config": {
                                "__cardStyle": {
                                    "borderStyle": "glow",
                                    "borderPulse": True,
                                    "panelYaw": 12,
                                    "titlePulse": True,
                                }
                            },
                        }
                    ],
                },
            },
        },
    }


def _dashboard_appearance_manual(
    authoring: Mapping[str, Any],
) -> dict[str, object]:
    """构建大屏外观专题手册。Args: authoring。"""
    appearance = cast(Mapping[str, Any], authoring["appearance"])
    schemas = cast(Mapping[str, Any], authoring["schemas"])
    return {
        "topic": "dashboard_appearance",
        "summary": TOPIC_SUMMARIES["dashboard_appearance"],
        "whereToConfigure": {
            "pageThemeAndBackground": (
                "design.create_dashboard / design.update_dashboard 的 "
                "theme_json（__base 设内置主题，__background 设画布底纹）"
            ),
            "pageCardDefaults": (
                "design.create_dashboard / design.update_dashboard 的 "
                "chrome_json.card（全屏卡片外观缺省，未设键继承主题）"
            ),
            "nodeCardOverride": (
                "design.apply_node_edits / design.update_node 的 "
                "config_json.__cardStyle（覆盖单卡片边框/辉光/呼吸/斜切）"
            ),
            "interactions": (
                "design.update_dashboard 的 chrome_json.interactions[]"
                "（点击、切换、漫游完播联动）"
            ),
            "editorSnapAndGrid": (
                "design.update_dashboard 的 chrome_json.editor（snap / grid）"
            ),
            "projectThemeAndBrand": (
                "projects.create_project / update_project 的 "
                "theme_json.__base 与 brand_json"
                "（productName / logoUrl / footerNote）；"
                "项目自定义主题 tokens 走 "
                "projects.create_theme / update_theme。"
            ),
        },
        "themes": appearance.get("themes", []),
        "backgrounds": appearance.get("backgrounds", []),
        "cardAppearanceControls": {
            "common": appearance.get("common", []),
            "groups": appearance.get("groups", []),
            "bareHidden": appearance.get("bareHidden", []),
            "glassVisible": appearance.get("glassVisible", []),
        },
        "interactionsSchema": schemas["interactions"],
        "examples": _appearance_examples(),
    }


def _v2_model_effect_example() -> dict[str, object]:
    """返回 v2 模型特效创建示例。"""
    return {
        "name": "platform_write",
        "arguments": {
            "operation": "effects.create_model_effect",
            "path": {"asset_id": "<三维模型素材 UUID>"},
            "body": {
                "name": "机组流场与热力特效",
                "description": "基于内置插件组合的 v2 特效方案",
                "definition": {
                    "schemaVersion": 2,
                    "variables": [
                        {
                            "key": "fanFrequency",
                            "label": "风机频率",
                            "unit": "Hz",
                            "kind": "number",
                            "defaultValue": 38,
                            "min": 0,
                            "max": 60,
                        }
                    ],
                    "plugins": [
                        {
                            "key": "airflow_main",
                            "label": "主风道粒子流",
                            "pluginId": "<插件 UUID>",
                            "pluginSlug": "builtin.airflow",
                            "pluginVersion": "1.0.0",
                            "defaultEnabled": True,
                            "config": {
                                "speedVar": "fanFrequency",
                                "speedMax": 50,
                            },
                        }
                    ],
                },
            },
        },
    }


_ASSET_UPLOAD_FLOW = (  # 素材直传与替换流程说明
    "上传 3D 模型或图片素材分三步：1) assets.presign 申请直传凭证"
    "（返回 url 与 fields）；2) 向 url 发送 multipart/form-data "
    "HTTP POST（先写 fields 全部键值，最后放 file 字段）；"
    "3) assets.finalize 确认入库。替换内容走 "
    "assets.presign_replacement → HTTP POST multipart → "
    "assets.replace_asset。"
)


def _model_effects_manual(authoring: Mapping[str, Any]) -> dict[str, object]:
    """构建三维模型特效专题手册。Args: authoring。"""
    twin_defs = cast(Mapping[str, Any], authoring["schemas"]["twin"]["$defs"])
    return {
        "topic": "model_effects",
        "summary": TOPIC_SUMMARIES["model_effects"],
        "layers": [
            (
                "1. 特效插件库：调 effects.list_plugins / get_plugin 查看"
                "内置插件（builtin.airflow、builtin.thermal、builtin.mechanics、"
                "builtin.holo-floor、builtin.material-theme-xray）与上传插件的"
                " configSchema、variables、presets；导入 .dtefx.zip 用 "
                "effects.import_plugin，发布用 effects.publish_plugin_version。"
            ),
            (
                "2. 模型特效方案：调 effects.create_model_effect / "
                "update_model_effect，推荐 schemaVersion=2 多插件编排，"
                "也兼容 v1 声明式单包；正文用 get_model_effect_definition。"
            ),
            (
                "3. twin-view 绑定：在 config_json.twin.model.effect 设 "
                "enabled=true、effectId、theme、xray、layerOverrides、"
                "showControls 与 variables[]；mode='point' 的第 i 个变量"
                "绑定到 field_key='modelEffectValues[i].value'。"
            ),
            (
                "4. 内置 3D 特效：在 config_json.twin 配 model.sceneEffects"
                "（starfield/pedestal/lightColumn）、parts[].effect"
                "（绑 partEffectValues[i].value）与 flows[]"
                "（绑 flowValues[i].intensity / active）。"
            ),
        ],
        "operations": {
            "plugins": [
                "effects.list_plugins",
                "effects.get_plugin",
                "effects.import_plugin",
                "effects.publish_plugin_version",
                "effects.deprecate_plugin_version",
                "effects.disable_plugin_version",
                "effects.delete_plugin_version",
            ],
            "modelEffects": [
                "effects.list_model_effects",
                "effects.get_model_effect",
                "effects.get_model_effect_definition",
                "effects.create_model_effect",
                "effects.update_model_effect",
                "effects.delete_model_effect",
            ],
        },
        "twinEffectSchemas": {
            "TwinModelEffect": twin_defs.get("TwinModelEffect"),
            "TwinModelEffectVarControl": twin_defs.get(
                "TwinModelEffectVarControl"
            ),
            "TwinSceneEffects": twin_defs.get("TwinSceneEffects"),
            "TwinPartEffect": twin_defs.get("TwinPartEffect"),
            "TwinFlowLink": twin_defs.get("TwinFlowLink"),
        },
        "v2ModelEffectExample": _v2_model_effect_example(),
        "pluginPackageRuntimes": {
            "declarative": "零脚本，entry 指向 template.json，编排内置原语。",
            "shader": "零脚本，entry 指向 shader.json + GLSL，公开屏可渲染。",
            "esm": (
                "单文件 entry.mjs，需 effect_plugin:manage 权限与开关 "
                "PLATFORM_EFFECT_PLUGIN_ESM_ENABLED，经静态扫描与发布审核。"
            ),
            "archiveLimits": (
                ".dtefx.zip 须含 plugin.json，压缩包 ≤5 MiB、解压 ≤10 MiB、"
                "≤64 文件、禁止路径穿越/符号链接；"
                "通过 effects.import_plugin 的 archive_base64 上传。"
            ),
        },
        "assetUploadFlow": _ASSET_UPLOAD_FLOW,
    }


def _bindings_manual(authoring: Mapping[str, Any]) -> dict[str, object]:
    """构建数据绑定专题手册。Args: authoring。"""
    schemas = cast(Mapping[str, Any], authoring["schemas"])
    return {
        "topic": "bindings",
        "summary": TOPIC_SUMMARIES["bindings"],
        "wireRule": (
            "detail_json 在平台线上契约中一律使用 snake_case："
            "archive 用 node_key，dataset 用 dataset_key，"
            "时间范围用 from_ms / to_ms / last_window / limit。"
            "切勿写成 camelCase（nodeKey / lastWindow）。"
        ),
        "sourceKinds": {
            "opcua": {
                "requiredField": "node_key",
                "format": "{source_id}:{point_code}",
                "note": (
                    "实时点位推送；查点位用 collection.list_points "
                    "或 collection.match_points。"
                ),
            },
            "static": {
                "requiredField": "static_value_json",
                "note": "固定常量值（数字、字符串、布尔或数组）。",
            },
            "computed": {
                "requiredField": "compute_json",
                "note": (
                    "引用同节点其它非 computed 槽执行 "
                    "sum/avg/min/max/product/diff/ratio 运算。"
                ),
            },
            "archive": {
                "requiredField": "detail_json",
                "example": {
                    "node_key": "<source_id>:<point_code>",
                    "range": {"last_window": "24h"},
                    "interval": "15m",
                    "aggregate": "avg",
                    "timezone": "Asia/Shanghai",
                },
            },
            "dataset": {
                "requiredField": "detail_json",
                "example": {
                    "dataset_key": "ds:<台账表 code>:<列 key>",
                    "range": {"last_window": "7d"},
                    "timezone": "Asia/Shanghai",
                },
            },
        },
        "arraySlotRules": (
            "列表式数组槽（如 rows[0].value、seriesValues[0].series）"
            "索引必须从 0 连续；实体钉定数组槽（is_entity_pinned=true，"
            "如 modelEffectValues[i].value、partValues[i].value）"
            "按归一化实体顺序编号，允许稀疏绑定。"
        ),
        "schemas": {
            "bindingDetail": wire_binding_detail(
                cast(Mapping[str, Any], schemas["bindingDetail"])
            ),
            "compute": wire_compute_schema(
                cast(Mapping[str, Any], schemas["compute"])
            ),
            "transform": schemas["transform"],
        },
    }


_WORKFLOW_BLUEPRINTS: dict[str, tuple[str, ...]] = {  # 业务编排步骤模板
    "collection": (
        (
            "1. collection.create_source 建 OPC UA/Modbus/HTTP 数据源"
            "（加密 OPC UA 先查 discover_certificate 与客户端证书）。"
        ),
        (
            "2. collection.test_source 测连通，"
            "browse_source / browse_subtree 分页浏览地址。"
        ),
        (
            "3. collection.create_points 或 import_points 建点，"
            "list_points / match_points 获取 node_key。"
        ),
        (
            "4. get_latest_history / list_history / aggregate_history "
            "核对采数与聚合结果。"
        ),
    ),
    "ledger": (
        (
            "1. ledger.create_table 建台账，create_column 建列"
            "（可结合 list_formulas / create_formula 复用公式库）。"
        ),
        (
            "2. validate_formula / preview_formula 校验试算，"
            "reorder_columns 调整列序。"
        ),
        (
            "3. create_record 录数，人工修正用 "
            "put_overrides / delete_overrides / clear_overrides。"
        ),
        (
            "4. 补数与重算用 start_backfill / start_recompute，"
            "取数用 read_latest / read_series。"
        ),
    ),
    "modeling": (
        (
            "1. list_operators 查算子；能管取数先查 "
            "get_bdm_capabilities / list_bdm_catalog / "
            "list_bdm_indicators / list_bdm_systems。"
        ),
        (
            "2. create_pipeline 或从模板调 "
            "create_workflow_from_template 建工作流，"
            "validate_pipeline 校验图结构。"
        ),
        (
            "3. start_run 触发训练，get_run / get_node_run / "
            "get_operator_results 查结果，"
            "save_pipeline_schedule 配定时训练。"
        ),
        (
            "4. deploy_run 或 publish_version + create_deployment "
            "发布；换版/回滚用 switch_deployment / "
            "rollback_deployment；"
            "推理用 predict/detect/calculate_open_model；"
            "台账公式接入用 register_formula / create_model_binding。"
        ),
        (
            "5. 写命令丢包或 409 进行中时，"
            "用 find_command / get_command 查持久回执。"
        ),
    ),
    "equipment": (
        (
            "1. create_workshop → create_room → create_ac_unit "
            "建立空调台账（改派用 relocate_ac_units）。"
        ),
        (
            "2. list_datasets / list_source_objects 查外库视图，"
            "put_ac_data_binding 绑定，"
            "put_metric_limits / put_compliance_policy 设达标口径。"
        ),
        (
            "3. list_raw_samples / list_raw_series / "
            "read_live_readings 核对工况，"
            "rebuild_startup_batches / list_startup_episodes 管开机。"
        ),
        (
            "4. create_ac_model / put_workflow_bindings / "
            "retrain_ac_model 建模型，predict/recommend 试算推荐，"
            "put_publication / publish_now 配预测下发。"
        ),
    ),
    "dashboardAndEffects": (
        (
            "1. create_project → create_dashboard 建大屏，"
            "按 topic='dashboard_appearance' "
            "配 theme_json 与 chrome_json。"
        ),
        (
            "2. 按 topic='model_effects' 查 effects.list_plugins → "
            "create_model_effect → 配 twin.model.effect 与 "
            "modelEffectValues 绑定。"
        ),
        (
            "3. create_node / apply_node_edits 构图，"
            "bindings.create_binding 按 snake_case detail_json 绑数。"
        ),
        (
            "4. validate_dashboard 校验，dashboard_preview 截图诊断，"
            "publish_dashboard 发布。"
        ),
    ),
    "reportsAndRuntimeParams": (
        (
            "1. read_report_runtime_settings 查时区与可用 API 连接，"
            "create_template → validate → preview_template 试算，"
            "start_render / read_render 出稿，create_schedule 配定时。"
        ),
        (
            "2. runtime_params.list_* / update_* / reset_* "
            "查看并调整各业务域在线运行参数。"
        ),
    ),
}


def _workflows_manual() -> dict[str, object]:
    """构建全业务端到端编排专题手册。"""
    return {
        "topic": "workflows",
        "summary": TOPIC_SUMMARIES["workflows"],
        "topicPointers": {
            name: {
                "name": "platform_describe",
                "arguments": {"topic": name},
            }
            for name in TOPIC_SUMMARIES
            if name != "workflows"
        },
        "blueprints": {
            key: list(steps) for key, steps in _WORKFLOW_BLUEPRINTS.items()
        },
    }

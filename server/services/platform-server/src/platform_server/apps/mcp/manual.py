"""从运行模块清单、编辑器文档类型和当前节点组装可分段读取的手册。"""

import hashlib
import re
from collections.abc import Mapping
from typing import Annotated, Any, Literal, Self, cast
from uuid import UUID

from pydantic import Field, model_validator

from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.gateway import Arguments
from platform_server.apps.mcp.module_guide import (
    fallback_example,
    resolve_binding_rows,
    slot_index_rule,
)
from platform_server.apps.mcp.schema_paths import field_schema
from platform_server.apps.mcp.topics import (
    TopicName,
    wire_binding_detail,
    wire_compute_schema,
)

type Document = Mapping[str, Any]


class Describe(Arguments):
    """表示 platform_describe 工具的查询参数。"""

    operation: str | None = Field(
        default=None,
        description=(
            "已登记操作名（如 effects.create_model_effect），返回路径/查询/"
            "body 契约、权限组、恢复策略与前置指引；与另三项互斥。"
        ),
    )
    module_type: str | None = Field(
        default=None,
        description=(
            "大屏模块类型（如 twin-view / category-combo-chart），"
            "返回完整配置字段、绑定槽、外观与示例；与另三项互斥。"
        ),
    )
    node_id: Annotated[UUID, Field(strict=False)] | None = Field(
        default=None,
        description=(
            "大屏节点 UUID，按真实模块附带当前配置与绑定；" "与另三项互斥。"
        ),
    )
    topic: TopicName | None = Field(
        default=None,
        description=(
            "专题手册名（tools 查 5 个工具用法；caller 查账号权限与服务状态；"
            "collection / ledger / equipment / modeling / reports / "
            "dashboard_appearance / model_effects / bindings / opcua / "
            "hierarchy / knowledge / workflows 查各领域细节）；与另三项互斥。"
        ),
    )
    section: Literal[
        "all",
        "fields",
        "bindings",
        "appearance",
        "examples",
        "advanced",
        "node",
    ] = Field(
        default="all",
        description=(
            "分段读取，仅用于 module_type 或 node_id："
            "fields/bindings/appearance/examples/advanced/node。"
        ),
    )
    field: str | None = Field(
        default=None,
        description=(
            "精准读取单项字段，仅用于 module_type 或 node_id；"
            "支持 series[0].width、series[].width、__cardStyle.bg、"
            "twin.model.effect、node.x。"
        ),
    )
    should_include_assets: bool = Field(
        default=False,
        alias="include_assets",
        description=(
            "仅模块/节点手册有效：false 时内联图片返 sha256 摘要，"
            "true 返原值。"
        ),
    )
    should_include_output: bool = Field(
        default=False,
        alias="include_output",
        description=(
            "仅 operation 有效：true 时附带 OpenAPI responses " "出参定义。"
        ),
    )

    @model_validator(mode="after")
    def check_target(self) -> Self:
        """校验查询目标互斥性与分段参数适用范围。"""
        targets = (self.operation, self.module_type, self.node_id, self.topic)
        if sum(value is not None for value in targets) != 1:
            raise ValueError(
                "operation、module_type、node_id、topic 必须且只能指定一项"
            )
        if (self.operation or self.topic) and (
            self.section != "all" or self.field
        ):
            raise ValueError("字段与分段读取用于模块或节点手册")
        return self


def assets_by_reference(value: object) -> object:
    """将内联图片替换为摘要引用对象。Args: value。"""
    if isinstance(value, str) and value.startswith("data:image/"):
        prefix = value.partition(",")[0]
        return {
            "asset_ref": "sha256:" + hashlib.sha256(value.encode()).hexdigest(),
            "media_type": prefix[5:].split(";")[0],
            "encoded_bytes": len(value.encode()),
        }
    if isinstance(value, dict):
        return {
            str(k): assets_by_reference(v)
            for k, v in cast(dict[str, object], value).items()
        }
    if isinstance(value, list):
        return [assets_by_reference(v) for v in cast(list[object], value)]
    return value


def _fields(
    fields: list[dict[str, Any]], prefix: str = ""
) -> dict[str, dict[str, Any]]:
    """展平模块配置字段定义并建立路径索引。Args: fields, prefix。"""
    found: dict[str, dict[str, Any]] = {}
    for field in fields:
        path = prefix + field["key"]
        found[path] = field
        found.update(_fields(field.get("fields") or [], path + "."))
        found.update(_fields(field.get("item_schema") or [], path + "[]."))
    return found


def _values(config: Any, parts: list[str]) -> object:
    """按路径表达式从配置对象中读取当前值。Args: config, parts。"""
    if not parts:
        return config
    match = re.fullmatch(r"([^\[\]]+)(?:\[(\d*)\])?", parts[0])
    if not isinstance(config, dict) or not match or match[1] not in config:
        return {"is_set": False}
    stored: Any = cast(Document, config)[match[1]]
    if match[2] is None:
        return _values(stored, parts[1:])
    if not isinstance(stored, list):
        return {"is_set": False}
    if match[2] == "":
        return [_values(item, parts[1:]) for item in cast(list[object], stored)]
    index = int(match[2])
    return (
        _values(cast(list[object], stored)[index], parts[1:])
        if index < len(cast(list[object], stored))
        else {"is_set": False}
    )


def _field_page(
    spec: Document, field: str, node: Document | None, docs: Document
) -> dict[str, object]:
    """构造单个配置字段的手册详情页。Args: spec, field, node, docs。"""
    field = field.removeprefix("config_json.")
    if field.startswith("__cardStyle."):
        return _shell_field(spec, node, field, docs)
    pattern = re.sub(r"\[\d+\]", "[]", field)
    info = _fields(spec["config_schema"]).get(pattern)
    editor: Document = spec.get("sub_editor") or {}
    if info is None:
        root, _, sub = pattern.partition(".")
        if root in ("twin", "twin2d") and editor.get("config_key") == root:
            complex_field = field_schema(docs["schemas"][root], sub)
            if complex_field:
                return {
                    "module_type": spec["type"],
                    "field": field,
                    "parameter": complex_field,
                    "configuredValue": (
                        _values(node["config_json"], field.split("."))
                        if node
                        else {"is_set": False}
                    ),
                }
        raise InputIssue(
            "field", "未知模块参数；用 section=fields 或 advanced 查看完整结构"
        )
    result: dict[str, object] = {
        "module_type": spec["type"],
        "field": field,
        "parameter": {k: v for k, v in info.items() if v is not None},
        "declaredDefault": info.get("default"),
        "isDefaultDeclared": info.get("default") is not None,
    }
    result["defaultSource"] = (
        "module.default_config"
        if field in spec["default_config"]
        else "field.default"
    )
    if field in spec["default_config"]:
        result["declaredDefault"] = spec["default_config"][field]
        result["isDefaultDeclared"] = True
    if node:
        result.update(
            node_id=node["id"],
            configuredValue=_values(node["config_json"], field.split(".")),
        )
    return result


def _example(
    spec: Document, extra: Document, defaults: Document
) -> dict[str, object]:
    """生成模块的创建示例与演示值说明。Args: spec, extra, defaults。"""
    raw_sample: dict[str, Any] = extra.get("example") or {}
    sample = raw_sample if raw_sample else fallback_example(str(spec["type"]))
    config: dict[str, Any] = {
        **spec["default_config"],
        **(sample.get("config") or {}),
    }
    if not config:
        config = {
            f["key"]: f["default"]
            for f in spec["config_schema"]
            if f.get("default") is not None
        }
    if (editor := spec.get("sub_editor")) and editor["config_key"] in defaults:
        config.setdefault(editor["config_key"], defaults[editor["config_key"]])
    return {
        "create": {
            "name": "platform_write",
            "arguments": {
                "operation": "design.create_node",
                "path": {"dashboard_id": "<大屏 UUID>"},
                "idempotency_key": "<唯一键>",
                "body": {
                    "module_type": spec["type"],
                    "x": 0,
                    "y": 0,
                    "w": spec["default_size"]["width"],
                    "h": spec["default_size"]["height"],
                    "config_json": config,
                },
            },
        },
        "previewValues": sample.get("values", {}),
        "note": "演示值用于理解槽位。生产取数请创建相应绑定。 ",
    }


def _slots(spec: Document) -> list[dict[str, object]]:
    """为模块绑定槽列表附加槽键示例。Args: spec。"""
    return [
        {
            **s,
            "fieldKeyExamples": (
                [
                    f"{s['key']}[0].{f['key']}"
                    for f in (s["array_fields"] or list[dict[str, Any]]())
                ]
                if s["is_array"]
                else [s["key"]]
            ),
        }
        for s in spec["bindings"]
    ]


_TWIN_EFFECT_WORKFLOW: dict[str, object] = {  # 三维模型特效编排指引
    "topicManual": {
        "name": "platform_describe",
        "arguments": {"topic": "model_effects"},
    },
    "editNote": (
        "修改 twin 子文档请使用 design.apply_node_edits 的 "
        "set_config: {'twin': <完整 twin 对象>}，"
        "不可用 patch_config 下钻 twin.*"
    ),
    "steps": [
        (
            "用 effects.list_plugins / get_plugin "
            "读取可用特效插件的 configSchema 与变量模板。"
        ),
        (
            "用 effects.create_model_effect 在目标 3D 模型素材下"
            "创建 v2 插件组合或 v1 声明式特效方案。"
        ),
        (
            "在节点 config_json.twin.model.effect 中设置 "
            "enabled=true、effectId 与 variables[]。"
        ),
        (
            "按完整 variables[] 数组下标 i（含 fixed 项），"
            "为 mode='point' 的项调用 bindings.create_binding "
            "绑定 modelEffectValues[i].value。"
        ),
    ],
}

_GEO_MAP_BOUNDARIES: dict[str, object] = {  # 地理地图边界结构示例
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "properties": {"name": "区域名称"},
            "geometry": {
                "type": "Polygon",
                "coordinates": [[[0, 0], [1, 0], [0, 1], [0, 0]]],
            },
        }
    ],
    "usage": (
        "Polygon 为线性环的数组，MultiPolygon "
        "再包一层多边形数组；坐标顺序为经度、纬度。"
    ),
}


def _advanced(spec: Document, docs: Document) -> dict[str, object]:
    """组装模块子编辑器、交互规则与专项工作流说明。Args: spec, docs。"""
    schemas: dict[str, object] = {}
    if editor := spec.get("sub_editor"):
        key = editor["config_key"]
        if key in docs["schemas"]:
            schemas[key] = docs["schemas"][key]
    if spec["type"] == "geo-map":
        schemas["boundaries"] = _GEO_MAP_BOUNDARIES
    advanced: dict[str, object] = {
        "subEditor": spec.get("sub_editor"),
        "documents": schemas,
        "documentDefaults": {
            k: docs["documentDefaults"][k]
            for k in schemas
            if k in docs["documentDefaults"]
        },
        "interactionEvents": docs["modules"][spec["type"]]["interactionEvents"],
        "interactionRule": {
            "scope": "dashboard.chrome_json.interactions[]",
            "schema": docs["schemas"]["interactions"],
        },
    }
    if spec["type"] == "twin-view":
        advanced["modelEffectWorkflow"] = _TWIN_EFFECT_WORKFLOW
    if spec["type"] == "twin-2d-view":
        advanced["twin2dPresets"] = docs.get("twin2dPresets", {})
        advanced["editNote"] = (
            "局部修改 twin2d 样式、单台设备、图元、状态变体、连线或画布请使用 "
            "design.apply_node_edits / dashboard_preview 的 twin2d_ops"
            "（target=style/style_prim/style_variant/node/node_prim/edge/"
            "canvas），修改共享样式会自动列出受影响设备；整体替换仍可用 "
            "set_config.twin2d（均自动执行绑定防错绑重映射）；"
            "不可用 patch_config 任意路径下钻 twin2d.*。"
        )
    if spec["type"] == "data-card":
        advanced["cardParts"] = docs.get("cardParts", [])
    if spec["type"] == "report-view":
        advanced["reportBindingFlow"] = {
            "listTemplates": "reports.list_templates",
            "readLatestRender": "reports.read_latest_render",
            "note": (
                "templateCode 填报告模板 code"
                "（留空取跨模板最新成功报告）；匿名公开屏禁止加载私有报告。"
            ),
        }
    return advanced


def module_manual(
    spec: Document, node: Document | None, args: Describe, catalog: Catalog
) -> object:
    """生成模块或节点手册并按需裁剪内联素材。

    Args: spec, node, args, catalog。
    """
    docs = catalog.authoring
    if args.field:
        result: object = (
            _node_parameter(args.field, node, catalog)
            if args.field.startswith("node.")
            else _field_page(spec, args.field, node, docs)
        )
    else:
        result = _sections(spec, node, args, catalog, docs)
    return result if args.should_include_assets else assets_by_reference(result)


def _sections(
    spec: Document,
    node: Document | None,
    args: Describe,
    catalog: Catalog,
    docs: Document,
) -> dict[str, object]:
    """按请求分段组装模块手册内容。

    Args: spec, node, args, catalog, docs。
    """
    extra = docs["modules"][spec["type"]]
    result: dict[str, object] = {
        "module_type": spec["type"],
        "name": spec["display_name"],
        "usage": spec["description"],
        "steps": [
            "按 default_size 放置节点，config_json 填模块字段。",
            "按 bindings 中的槽键配置数据来源。",
            "按 expected_version 临时预览，再以同一补丁保存。",
        ],
        "sections": [
            "fields",
            "bindings",
            "appearance",
            "examples",
            "advanced",
            "node",
        ],
    }
    _configuration_sections(result, spec, node, args.section, catalog, docs)
    if args.section in {"all", "examples"}:
        result["examples"] = _example(spec, extra, docs["documentDefaults"])
    if args.section in {"all", "advanced"}:
        result["advanced"] = _advanced(spec, docs)
    if args.section in {"all", "node"}:
        create = catalog.describe("design.create_node")
        result["node"] = {
            "parameterSchema": cast(Document, create["components"])["schemas"][
                "NodeCreateIn"
            ],
            "current": node,
            "readAssets": (
                "include_assets=true "
                "返回原值；默认用类型、摘要、字节数引用内联图片。"
            ),
        }
    return result


def _configuration_sections(
    result: dict[str, object],
    spec: Document,
    node: Document | None,
    section: str,
    catalog: Catalog,
    docs: Document,
) -> None:
    """填充字段、绑定与外观三个配置分段。

    Args: result, spec, node, section, catalog, docs。
    """
    extra = docs["modules"][spec["type"]]
    if section in {"all", "fields"}:
        result["fields"] = {
            "config_schema": spec["config_schema"],
            "default_config": spec["default_config"],
            "field_types": spec["field_types"],
            "content_keys": spec["content_keys"],
            "default_size": spec["default_size"],
            "isContainer": spec["is_container"],
            "region": spec["region"],
            "defaults": (
                "节点显式值覆盖模块默认值。default=null "
                "表示清单未给出具体默认值；条件配置见 when。"
            ),
        }
    if section in {"all", "bindings"}:
        binding_block: dict[str, object] = {
            "slots": _slots(spec),
            "slotIndexRule": slot_index_rule(str(spec["type"])),
            "example": _binding_example(spec),
            "types": spec["binding_data_types"],
            "wireRule": (
                "detail_json 线上契约一律使用 snake_case："
                "archive 用 node_key，dataset 用 dataset_key，"
                "时间范围用 from_ms / to_ms / last_window / limit。"
            ),
            "create": catalog.describe("bindings.create_binding"),
            "documents": {
                "bindingDetail": wire_binding_detail(
                    docs["schemas"]["bindingDetail"]
                ),
                "compute": wire_compute_schema(docs["schemas"]["compute"]),
                "transform": docs["schemas"]["transform"],
            },
        }
        if node is not None:
            binding_block["resolvedBindingRows"] = resolve_binding_rows(
                str(spec["type"]),
                cast(Document, node.get("config_json") or {}),
                cast(list[Mapping[str, Any]], node.get("bindings") or []),
                docs,
            )
        result["bindings"] = binding_block
    if section in {"all", "appearance"}:
        result["appearance"] = {
            "path": "config_json.__cardStyle",
            "editorControls": docs["appearance"],
            "chrome": spec["chrome"],
            "configurable": extra["chromeConfigurable"],
            "keys": [
                k
                for k in spec["chrome_keys"]
                if k["key"] not in extra["unsupportedChromeKeys"]
            ],
            "excluded": extra["unsupportedChromeKeys"],
            "presets": spec["config_presets"],
        }


def _shell_field(
    spec: Document, node: Document | None, field: str, docs: Document
) -> dict[str, object]:
    """构造卡片外壳外观字段的手册说明。Args: spec, node, field, docs。"""
    key = field.split(".", 1)[1]
    vocabulary = next(
        (entry for entry in spec["chrome_keys"] if entry["key"] == key), None
    )
    if not vocabulary:
        raise InputIssue("field", "未知卡片外观参数")
    appearance = docs["appearance"]
    controls = [
        *appearance["common"],
        *(item for group in appearance["groups"] for item in group["fields"]),
    ]
    control = next((item for item in controls if item["key"] == key), None)
    extras = docs["modules"][spec["type"]]
    return {
        "module_type": spec["type"],
        "field": field,
        "parameter": vocabulary,
        "editorControl": control,
        "configurable": extras["chromeConfigurable"]
        and key not in extras["unsupportedChromeKeys"],
        "bareHidden": spec["chrome"] == "bare"
        and key in appearance["bareHidden"],
        "configuredValue": (
            _values(node["config_json"], field.split("."))
            if node
            else {"is_set": False}
        ),
        "inheritance": "未设置时读取大屏卡片外观和主题。",
    }


def _binding_example(spec: Document) -> dict[str, object] | None:
    """生成模块的示例数据绑定调用。Args: spec。"""
    for slot in spec["bindings"]:
        children: list[dict[str, Any]] = slot.get("array_fields") or []
        child = children[0] if children else slot
        if slot["is_array"] and not children:
            continue
        key = (
            f"{slot['key']}[0].{child['key']}"
            if slot["is_array"]
            else slot["key"]
        )
        body: dict[str, object] = {"field_key": key}
        if child["is_time_series"]:
            body.update(
                source_kind="archive",
                detail_json={
                    "node_key": "<真实 node_key>",
                    "range": {"last_window": "1h"},
                },
            )
        else:
            body.update(
                source_kind="static",
                static_value_json={"string": "示例", "boolean": True}.get(
                    child["data_type"], 1
                ),
            )
        return {
            "name": "platform_write",
            "arguments": {
                "operation": "bindings.create_binding",
                "path": {"node_id": "<节点 UUID>"},
                "body": body,
                "idempotency_key": "<唯一键>",
            },
        }
    return None


def _node_parameter(
    path: str, node: Document | None, catalog: Catalog
) -> dict[str, object]:
    """返回节点顶层字段的读写契约与当前值。Args: path, node, catalog。"""
    key = path.removeprefix("node.")
    create = cast(Document, catalog.schemas["NodeCreateIn"])["properties"]
    update = cast(Document, catalog.schemas["NodeUpdateIn"])["properties"]
    read = cast(Document, catalog.schemas["NodeOut"])["properties"]
    if key not in read and key not in create:
        raise InputIssue("field", "未知节点字段，请查 section=node")
    return {
        "field": path,
        "create": create.get(key),
        "update": update.get(key),
        "output": read.get(key),
        "configuredValue": node.get(key) if node else {"is_set": False},
    }

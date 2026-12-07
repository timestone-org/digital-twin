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
from platform_server.apps.mcp.schema_paths import field_schema

type Document = Mapping[str, Any]


class Describe(Arguments):
    operation: str | None = None
    module_type: str | None = None
    node_id: Annotated[UUID, Field(strict=False)] | None = None
    section: Literal[
        "all",
        "fields",
        "bindings",
        "appearance",
        "examples",
        "advanced",
        "node",
    ] = "all"
    field: str | None = None
    should_include_assets: bool = Field(default=False, alias="include_assets")
    should_include_output: bool = Field(default=False, alias="include_output")

    @model_validator(mode="after")
    def check_target(self) -> Self:
        if (
            sum(
                v is not None
                for v in (self.operation, self.module_type, self.node_id)
            )
            != 1
        ):
            raise ValueError(
                "operation、module_type、node_id 必须且只能指定一项"
            )
        if self.operation and (self.section != "all" or self.field):
            raise ValueError("字段与分段读取用于模块或节点手册")
        return self


def assets_by_reference(value: object) -> object:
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
    found: dict[str, dict[str, Any]] = {}
    for field in fields:
        path = prefix + field["key"]
        found[path] = field
        found.update(_fields(field.get("fields") or [], path + "."))
        found.update(_fields(field.get("item_schema") or [], path + "[]."))
    return found


def _values(config: Any, parts: list[str]) -> object:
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
    sample: dict[str, Any] = extra.get("example") or {}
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


def _advanced(spec: Document, docs: Document) -> dict[str, object]:
    schemas: dict[str, object] = {}
    if editor := spec.get("sub_editor"):
        key = editor["config_key"]
        if key in docs["schemas"]:
            schemas[key] = docs["schemas"][key]
    if spec["type"] == "geo-map":
        schemas["boundaries"] = {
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
    return {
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


def module_manual(
    spec: Document, node: Document | None, args: Describe, catalog: Catalog
) -> object:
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
    _configuration_sections(result, spec, args.section, catalog, docs)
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
    section: str,
    catalog: Catalog,
    docs: Document,
) -> None:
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
        result["bindings"] = {
            "slots": _slots(spec),
            "example": _binding_example(spec),
            "types": spec["binding_data_types"],
            "create": catalog.describe("bindings.create_binding"),
            "documents": {
                k: docs["schemas"][k]
                for k in ("bindingDetail", "compute", "transform")
            },
        }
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
                    "nodeKey": "<真实 node_key>",
                    "range": {"lastWindow": "1h"},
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

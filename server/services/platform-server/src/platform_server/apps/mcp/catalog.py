"""已登记的业务操作与按需展开的 OpenAPI 输入契约。"""

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from platform_server.apps.mcp.discovery import (
    ALIASES,
    TOOL_ENTRIES,
    extras,
    matches,
)
from platform_server.apps.mcp.operation_guides import usage_guide_for
from platform_server.apps.mcp.permissions import GuardIndex
from platform_server.apps.mcp.recovery import KEYED_MODES, mode, recovery_info
from platform_server.apps.mcp.registry import (
    GROUP_DESCRIPTIONS,
    GROUPS,
    OPERATION_NAMES,
    OPERATION_SUMMARIES,
    READ_POST_OPERATIONS,
)
from platform_server.apps.mcp.topics import TOPIC_SUMMARIES
from platform_server.settings import API_PREFIX

_GROUPS = GROUPS  # 已登记的功能组路由映射


@lru_cache(maxsize=1)
def _authoring() -> dict[str, Any]:
    """读取模块创作与外观配置说明文档。"""
    directory = Path(__file__).parent
    docs: dict[str, Any] = json.loads(
        (directory / "authoring_specs.json").read_text(encoding="utf-8")
    )
    docs["appearance"] = json.loads(
        (directory / "appearance_fields.json").read_text(encoding="utf-8")
    )
    return docs


@dataclass(frozen=True)
class Operation:
    """从平台契约取得的单个受控操作。"""

    name: str
    path: str
    method: str
    spec: Mapping[str, Any]

    @property
    def is_read_only(self) -> bool:
        """判断该操作是否为只读操作。"""
        return self.method == "get" or self.name in READ_POST_OPERATIONS

    @property
    def keyed(self) -> bool:
        """判断该操作是否采用幂等键恢复模式。"""
        return mode(self.name, is_read_only=self.is_read_only) in KEYED_MODES

    @property
    def has_required_idempotency_header(self) -> bool:
        """OpenAPI 是否将该操作的 Idempotency-Key 标为必填请求头。"""
        return any(
            param["in"] == "header"
            and param["name"].lower() == "idempotency-key"
            and bool(param.get("required"))
            for param in self.spec.get("parameters", [])
        )

    @property
    def requires_idempotency_key(self) -> bool:
        """调用该操作时 MCP 工具参数顶层是否必须提供 idempotency_key。"""
        return (
            self.keyed and not self.is_read_only
        ) or self.has_required_idempotency_header

    @property
    def summary_text(self) -> str:
        """返回操作的摘要说明文本。"""
        return OPERATION_SUMMARIES.get(self.name, str(self.spec["summary"]))

    def summary(self) -> dict[str, object]:
        """返回用于目录检索的操作摘要字典。"""
        return {
            "operation": self.name,
            "summary": self.summary_text,
            "tool": "platform_read" if self.is_read_only else "platform_write",
        }


class Catalog:
    """运行版本的路由契约，只记录已登记的方法和路径。"""

    def __init__(
        self, schema: Mapping[str, Any], guards: GuardIndex | None = None
    ) -> None:
        """根据 OpenAPI 契约与路由守卫初始化操作目录。Args: schema, guards。"""
        self.authoring = _authoring()
        self.modules: list[dict[str, Any]] = []
        self.guards = guards or {}
        self.schemas: Mapping[str, object] = schema["components"]["schemas"]
        self.operations: dict[str, Operation] = {}
        for group, routes in _GROUPS.items():
            for suffix, methods in routes.items():
                path = f"{API_PREFIX}/{suffix}"
                for method in methods.split():
                    spec = schema["paths"][path][method]
                    short = OPERATION_NAMES.get(
                        (group, suffix, method),
                        spec["operationId"].split("_api_v1_")[0],
                    )
                    name = f"{group}.{short}"
                    if name in self.operations:
                        raise ValueError(f"重复的 MCP 操作 {name}")
                    self.operations[name] = Operation(name, path, method, spec)

    def discover(self, group: str, search: str) -> dict[str, object]:
        """按组和名称检索。Args: group, search。"""
        if group and group not in {*_GROUPS, "modules", "tools", "topics"}:
            raise ValueError("未知功能组")
        if not group and not search:
            return {
                "startHere": [
                    (
                        "1. 调用 platform_describe(topic='tools') "
                        "获取全部 5 个常驻工具的完整使用方法与参数细节。"
                    ),
                    (
                        "2. 用 platform_discover(group=...) 或 search 找操作、"
                        "大屏模块、工具与领域专题手册。"
                    ),
                    (
                        "3. 调用前先用 platform_describe(operation=... / "
                        "module_type=... / node_id=... / topic=...) "
                        "确认精确契约与前置条件。"
                    ),
                ],
                "groups": list(_GROUPS),
                "groupDescriptions": dict(GROUP_DESCRIPTIONS),
                "topics": [
                    {
                        "topic": key,
                        "summary": text,
                        "nextCall": {
                            "name": "platform_describe",
                            "arguments": {"topic": key},
                        },
                    }
                    for key, text in TOPIC_SUMMARIES.items()
                ],
                "tools": [
                    {
                        "name": tool_name,
                        "summary": entry.summary,
                        "nextCall": entry.next_call,
                    }
                    for tool_name, entry in TOOL_ENTRIES.items()
                ],
                "searchAlso": ["modules", "tools", "topics"],
                "moduleHelp": (
                    "platform_describe(module_type=...)、"
                    "platform_describe(node_id=...) 或 "
                    "platform_describe(topic=...)"
                ),
            }
        items = [
            op.summary()
            for op in self.operations.values()
            if (not group or op.name.startswith(f"{group}."))
            and matches(
                search,
                [op.name, op.summary_text, *ALIASES.get(op.name, ())],
            )
        ]
        return {"operations": items, **extras(search, group, self.modules)}

    def lookup(self, name: str) -> Operation:
        """按操作名查找已登记操作。Args: name。"""
        if name not in self.operations:
            raise ValueError("未登记的操作，请先使用 platform_discover")
        return self.operations[name]

    def describe(
        self, name: str, *, should_include_output: bool = False
    ) -> dict[str, object]:
        """附带输入所引用的 schema。Args: name, should_include_output。"""
        op = self.lookup(name)
        detail: dict[str, object] = {
            **op.summary(),
            "method": op.method.upper(),
            "recovery": recovery_info(name, is_read_only=op.is_read_only),
            "pathTemplate": op.path,
            "parameters": op.spec.get("parameters", []),
            "body": op.spec.get("requestBody", {})
            .get("content", {})
            .get("application/json", {})
            .get("schema"),
            "idempotencyKey": (
                "required" if op.requires_idempotency_key else "unsupported"
            ),
            "description": (
                op.spec.get("description", "").split("Args:")[0].strip()
                or op.summary_text
            ),
            "result": _result_shape(name),
            "authorization": {
                "serviceGuards": self.guards.get((op.path, op.method)),
                "policy": "须满足服务权限组，并通过网关当前路由规则。",
            },
        }
        detail["call"] = _call_shape(op, detail["body"])
        _attach_operation_guides(detail, name)
        if should_include_output:
            detail["responses"] = op.spec.get("responses", {})
        return {**detail, "components": {"schemas": self._references(detail)}}

    def _references(self, detail: dict[str, object]) -> dict[str, object]:
        """收集详情中引用的全部 schema 定义。Args: detail。"""
        schemas: dict[str, object] = {}
        pending = [json.dumps(detail)]
        while pending:
            for key in re.findall(
                r'#/components/schemas/([^"]+)', pending.pop()
            ):
                if key not in schemas:
                    schemas[key] = self.schemas[key]
                    pending.append(json.dumps(schemas[key]))
        return schemas


_MODULE_CONSUMERS = frozenset(  # 消费模块契约的操作集合
    {
        "design.create_node",
        "design.apply_node_edits",
        "design.update_node",
        "design.replace_layout",
        "design.import_dashboard",
        "bindings.create_binding",
        "bindings.update_binding",
    }
)
_DASHBOARD_APPEARANCE_OPS = frozenset(  # 涉及大屏外观契约的操作集合
    {
        "design.create_dashboard",
        "design.update_dashboard",
    }
)
_EFFECT_GUIDE_OPS = frozenset(  # 涉及模型特效手册的操作集合
    {
        "effects.list_plugins",
        "effects.get_plugin",
        "effects.import_plugin",
        "effects.create_model_effect",
        "effects.update_model_effect",
        "effects.get_model_effect_definition",
    }
)
_BINDING_GUIDE_OPS = frozenset(  # 涉及绑定线协议契约的操作集合
    {
        "bindings.create_binding",
        "bindings.update_binding",
    }
)


def _attach_operation_guides(detail: dict[str, object], name: str) -> None:
    """为操作详情附加相关专题契约与调用指引。Args: detail, name。"""
    if name in {
        "design.read_node_outline",
        "design.read_dashboard",
        "design.list_nodes",
    }:
        detail["outline"] = {
            "view": "outline",
            "filters": ["region", "module_type", "client_key"],
            "result": "直接返回 row_version、total_nodes、nodes。",
        }
    if name == "design.apply_node_edits":
        detail["idempotencyKeyFormat"] = (
            "UUID；与原账号、原大屏和请求参数绑定。"
        )
    if name in _MODULE_CONSUMERS:
        detail["moduleContract"] = _module_contract()
    if name in _DASHBOARD_APPEARANCE_OPS:
        detail["dashboardAppearanceContract"] = {
            "manual": {
                "name": "platform_describe",
                "arguments": {"topic": "dashboard_appearance"},
            },
            "usage": (
                "先读取 dashboard_appearance 专题手册获取内置主题"
                "（theme_json.__base）、画布背景（theme_json.__background）、"
                "卡片外观特效（chrome_json.card）与联动规则"
                "（chrome_json.interactions）的完整枚举与示例。"
            ),
        }
    if name in _EFFECT_GUIDE_OPS:
        detail["effectAuthoringContract"] = {
            "manual": {
                "name": "platform_describe",
                "arguments": {"topic": "model_effects"},
            },
            "usage": (
                "先读取 model_effects 专题手册了解插件 configSchema、"
                "v2 插件编排正文，以及 twin-view 节点中 "
                "twin.model.effect 与 modelEffectValues 的绑定方式。"
            ),
        }
    if name in _BINDING_GUIDE_OPS:
        detail["bindingWireContract"] = {
            "manual": {
                "name": "platform_describe",
                "arguments": {"topic": "bindings"},
            },
            "usage": (
                "detail_json 一律使用 snake_case（node_key / dataset_key / "
                "range.last_window / from_ms / to_ms）。"
            ),
        }
    if guide := usage_guide_for(name):
        detail["usageGuide"] = guide


def _call_shape(op: Operation, body: object) -> dict[str, object]:
    """构建 MCP 实际调用的参数模板。Args: op, body。"""
    arguments: dict[str, object] = {"operation": op.name}
    for location in ("path", "query"):
        inputs = {
            param["name"]: param["schema"].get("default", f"<{param['name']}>")
            for param in op.spec.get("parameters", [])
            if param["in"] == location
        }
        if inputs:
            arguments[location] = inputs
    if body is not None:
        arguments["body"] = "<按 body 及 components.schemas 构造 JSON>"
    if op.requires_idempotency_key:
        arguments["idempotency_key"] = "<本次操作的稳定唯一键>"
    return {"name": op.summary()["tool"], "arguments": arguments}


def _module_contract() -> dict[str, object]:
    """返回大屏模块契约的指引结构。"""
    return {
        "manual": {
            "name": "platform_describe",
            "arguments": {"module_type": "<实际模块类型>"},
        },
        "instance": {
            "name": "platform_describe",
            "arguments": {"node_id": "<节点 UUID>"},
        },
        "list": "design.list_module_types",
        "read": {
            "name": "platform_read",
            "arguments": {
                "operation": "design.read_module_type",
                "path": {"module_type": "<实际模块类型>"},
            },
        },
        "fields": [
            "config_schema",
            "default_config",
            "bindings",
            "chrome_keys",
            "config_presets",
            "sub_editor",
        ],
        "usage": (
            "展开选定模块的字段、子项、条件和槽名后再写 config_json。"
            "数组绑定槽使用 清单键[行号].子键。"
        ),
    }


def _result_shape(name: str) -> str:
    """返回指定操作的响应结构说明。Args: name。"""
    if name == "design.list_module_types":
        return "模块摘要数组，每项含 type、display_name、category。"
    if name == "design.read_node_outline":
        return "结构对象，含版本、尺寸、节点清单与总数。"
    return "先检查 isError 和 http_status，业务载荷见 response.data。"

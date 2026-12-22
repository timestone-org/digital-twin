"""已登记的平台及同网关跨服务业务操作与按需展开的 OpenAPI 契约。"""

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, cast

from lib.auth import CallerContext
from platform_server.apps.mcp.discovery import (
    ALIASES,
    TOOL_ENTRIES,
    extras,
    matches,
)
from platform_server.apps.mcp.external_services import (
    EXTERNAL_GROUP_DESCRIPTIONS,
    EXTERNAL_OPERATION_NAMES,
    EXTERNAL_OPERATION_SUMMARIES,
    EXTERNAL_READ_POST_OPERATIONS,
    EXTERNAL_SERVICES,
    external_guards_for,
    external_service_for_operation,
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

_GROUPS = GROUPS  # 平台本服务功能组路由映射
_ALL_GROUP_DESCRIPTIONS: dict[str, str] = {  # 平台与跨服务全部分组说明
    **GROUP_DESCRIPTIONS,
    **EXTERNAL_GROUP_DESCRIPTIONS,
}
_ALL_READ_POST = READ_POST_OPERATIONS | EXTERNAL_READ_POST_OPERATIONS
_ALL_SUMMARIES: dict[str, str] = {  # 平台与跨服务中文摘要汇总
    **OPERATION_SUMMARIES,
    **EXTERNAL_OPERATION_SUMMARIES,
}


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
    """从平台或同网关服务契约取得的单个受控操作。"""

    name: str
    path: str
    method: str
    spec: Mapping[str, Any]
    service: str = "platform"

    @property
    def is_read_only(self) -> bool:
        """判断该操作是否为只读操作。"""
        return self.method == "get" or self.name in _ALL_READ_POST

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
        return _ALL_SUMMARIES.get(self.name, str(self.spec["summary"]))

    def summary(self) -> dict[str, object]:
        """返回用于目录检索的操作摘要字典。"""
        return {
            "operation": self.name,
            "summary": self.summary_text,
            "tool": "platform_read" if self.is_read_only else "platform_write",
        }


class Catalog:
    """运行版本的路由契约，按服务隔离登记全部受控方法与路径。"""

    def __init__(
        self,
        schema: Mapping[str, Any],
        guards: GuardIndex | None = None,
        extra_schemas: Mapping[str, Mapping[str, Any]] | None = None,
    ) -> None:
        """根据平台与同网关服务 OpenAPI 契约初始化操作目录。

        Args: schema, guards, extra_schemas。
        """
        self.authoring = _authoring()
        self.modules: list[dict[str, Any]] = []
        self.guards = guards or {}
        self.schemas: Mapping[str, object] = schema["components"]["schemas"]
        self.service_schemas: dict[str, Mapping[str, Any]] = {
            "platform": schema["components"]["schemas"]
        }
        self.service_status: dict[str, str] = {"platform": "loaded"}
        self.operations: dict[str, Operation] = {}
        self._load_platform(schema)
        self._load_external(extra_schemas or {})

    def _load_platform(self, schema: Mapping[str, Any]) -> None:
        """装载平台服务本体的全部已登记操作。Args: schema。"""
        for group, routes in _GROUPS.items():
            for suffix, methods in routes.items():
                path = f"{API_PREFIX}/{suffix}"
                for method in methods.split():
                    spec = schema["paths"][path][method]
                    short = OPERATION_NAMES.get(
                        (group, suffix, method),
                        spec["operationId"].split("_api_v1_")[0],
                    )
                    self._register(
                        Operation(f"{group}.{short}", path, method, spec)
                    )

    def _load_external(
        self, extra_schemas: Mapping[str, Mapping[str, Any]]
    ) -> None:
        """按需装载已部署同网关服务的受控操作。Args: extra_schemas。"""
        for service in EXTERNAL_SERVICES:
            doc = extra_schemas.get(service.name)
            if doc is None:
                self.service_status[service.name] = "unavailable"
                continue
            self.service_schemas[service.name] = doc["components"]["schemas"]
            self.service_status[service.name] = "loaded"
            paths = cast(Mapping[str, Any], doc["paths"])
            for suffix, methods in service.routes.items():
                path = f"{service.api_prefix}/{suffix}"
                raw_item: object = paths.get(path)
                if not isinstance(raw_item, Mapping):
                    continue
                route_item = cast(Mapping[str, Any], raw_item)
                for method in methods.split():
                    raw_spec: object = route_item.get(method)
                    if not isinstance(raw_spec, Mapping):
                        continue
                    spec = cast(Mapping[str, Any], raw_spec)
                    short = EXTERNAL_OPERATION_NAMES[
                        service.group, suffix, method
                    ]
                    self._register(
                        Operation(
                            f"{service.group}.{short}",
                            path,
                            method,
                            spec,
                            service=service.name,
                        )
                    )

    def _register(self, op: Operation) -> None:
        """登记单条操作并拦截重名冲突。Args: op。"""
        if op.name in self.operations:
            raise ValueError(f"重复的 MCP 操作 {op.name}")
        self.operations[op.name] = op

    def discover(
        self,
        group: str,
        search: str,
        *,
        caller: CallerContext | None = None,
    ) -> dict[str, object]:
        """按组和名称检索。Args: group, search, caller。"""
        valid_groups = {
            *_ALL_GROUP_DESCRIPTIONS,
            "modules",
            "tools",
            "topics",
        }
        if group and group not in valid_groups:
            raise ValueError("未知功能组")
        if not group and not search:
            return self._overview(caller)
        items = [
            op.summary()
            for op in self.operations.values()
            if (not group or op.name.startswith(f"{group}."))
            and matches(
                search,
                [op.name, op.summary_text, *ALIASES.get(op.name, ())],
            )
        ]
        payload: dict[str, object] = {
            "operations": items,
            **extras(search, group, self.modules),
        }
        if (
            group in EXTERNAL_GROUP_DESCRIPTIONS
            and self.service_status.get(group) != "loaded"
        ):
            payload["serviceStatus"] = {group: "unavailable"}
            payload["note"] = f"服务 {group} 当前未部署或暂不可达。"
        return payload

    def _overview(self, caller: CallerContext | None) -> dict[str, object]:
        """返回空参发现时的完整能力地图与调用者摘要。Args: caller。"""
        overview: dict[str, object] = {
            "startHere": [
                (
                    "1. 调用 platform_describe(topic='tools') 获取全部 5 个"
                    "常驻工具用法，或 topic='caller' 查看当前账号完整权限码。"
                ),
                (
                    "2. 用 platform_discover(group=...) 或 search 找操作"
                    "（含同网关 opcua / hierarchy / knowledge / assistant）、"
                    "大屏模块、工具与领域专题手册。"
                ),
                (
                    "3. 调用前先用 platform_describe(operation=... / "
                    "module_type=... / node_id=... / topic=...) "
                    "确认精确契约、槽位映射与前置条件。"
                ),
            ],
            "groups": list(_ALL_GROUP_DESCRIPTIONS),
            "groupDescriptions": dict(_ALL_GROUP_DESCRIPTIONS),
            "services": dict(self.service_status),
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
        if caller is not None:
            overview["caller"] = {
                "username": caller.username,
                "role": caller.role,
                "permissionCount": len(caller.permissions),
                "nextCall": {
                    "name": "platform_describe",
                    "arguments": {"topic": "caller"},
                },
            }
        return overview

    def lookup(self, name: str) -> Operation:
        """按操作名查找已登记操作。Args: name。"""
        if name in self.operations:
            return self.operations[name]
        if external := external_service_for_operation(name):
            raise ValueError(
                f"服务 {external.name} 当前未部署或暂不可达，无法执行 {name}"
            )
        raise ValueError("未登记的操作，请先使用 platform_discover")

    def describe(
        self, name: str, *, should_include_output: bool = False
    ) -> dict[str, object]:
        """附带输入所引用的 schema。Args: name, should_include_output。"""
        op = self.lookup(name)
        guards = (
            self.guards.get((op.path, op.method))
            if op.service == "platform"
            else external_guards_for(op.name, is_read_only=op.is_read_only)
        )
        detail: dict[str, object] = {
            **op.summary(),
            "service": op.service,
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
                "serviceGuards": guards,
                "policy": "须满足服务权限组，并通过网关当前路由规则。",
            },
        }
        detail["call"] = _call_shape(op, detail["body"])
        _attach_operation_guides(detail, name)
        if should_include_output:
            detail["responses"] = op.spec.get("responses", {})
        return {
            **detail,
            "components": {"schemas": self._references(detail, op.service)},
        }

    def _references(
        self, detail: dict[str, object], service: str = "platform"
    ) -> dict[str, object]:
        """按所属服务收集详情中引用的全部 schema 定义。

        Args: detail, service。
        """
        pool = self.service_schemas[service]
        schemas: dict[str, object] = {}
        pending = [json.dumps(detail)]
        while pending:
            for key in re.findall(
                r'#/components/schemas/([^"]+)', pending.pop()
            ):
                if key not in schemas and key in pool:
                    schemas[key] = pool[key]
                    pending.append(json.dumps(schemas[key]))
        return schemas


_MODULE_CONSUMERS = frozenset(  # 消费模块契约的操作集合
    {
        "design.create_node",
        "design.apply_node_edits",
        "design.check_candidate",
        "design.clone_nodes",
        "design.mutate_config_rows",
        "design.align_twin2d_prims",
        "design.manage_twin2d_styles",
        "design.manage_twin2d_pipes",
        "design.inspect_twin3d",
        "design.manage_twin3d_entities",
        "design.update_node",
        "design.replace_layout",
        "design.import_dashboard",
        "bindings.create_binding",
        "bindings.update_binding",
        "bindings.plan_bindings",
        "bindings.apply_bindings",
    }
)
_DASHBOARD_APPEARANCE_OPS = frozenset(  # 涉及大屏外观契约的操作集合
    {
        "design.create_dashboard",
        "design.update_dashboard",
        "design.check_candidate",
        "design.verify_interactions",
        "design.open_draft_bridge",
        "design.sync_draft_bridge",
    }
)
_EFFECT_GUIDE_OPS = frozenset(  # 涉及模型特效手册的操作集合
    {
        "effects.list_plugins",
        "effects.get_plugin",
        "effects.list_plugin_references",
        "effects.upload_plugin_thumbnail",
        "effects.import_plugin",
        "effects.delete_plugin",
        "effects.create_model_effect",
        "effects.update_model_effect",
        "effects.get_model_effect_definition",
    }
)
_BINDING_GUIDE_OPS = frozenset(  # 涉及绑定线协议契约的操作集合
    {
        "bindings.create_binding",
        "bindings.update_binding",
        "bindings.plan_bindings",
        "bindings.apply_bindings",
        "design.inspect_data_quality",
        "design.inspect_live_runtime",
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
                "range.last_window / from_ms / to_ms）；"
                "先调 platform_describe(node_id=...) 获取精确槽位映射。"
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
            "展开选定模块的字段、槽位下标规则与示例后再写 config_json；"
            "建好节点后调 platform_describe(node_id=...) "
            "直接查 resolvedBindingRows。"
        ),
    }


def _result_shape(name: str) -> str:
    """返回指定操作的响应结构说明。Args: name。"""
    if name == "design.list_module_types":
        return "模块摘要数组，每项含 type、display_name、category。"
    if name == "design.read_node_outline":
        return "结构对象，含版本、尺寸、节点清单与总数。"
    return "先检查 isError 和 http_status，业务载荷见 response.data。"

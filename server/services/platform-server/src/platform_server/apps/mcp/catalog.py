"""已登记的业务操作与按需展开的 OpenAPI 输入契约。"""

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from platform_server.apps.mcp.discovery import ALIASES, extras, matches
from platform_server.apps.mcp.permissions import GuardIndex
from platform_server.apps.mcp.recovery import mode, recovery_info
from platform_server.settings import API_PREFIX

# 每项显式列出方法；给 REST 新增方法不会自动扩大 MCP 的权限面。
_GROUPS = {
    "collection": {
        "collect-sources": "get post",
        "collect-sources/{source_id}": "get patch delete",
        "collect-sources/{source_id}:browse": "post",
        "collect-sources/{source_id}:browse-subtree": "post",
        "collect-sources/{source_id}:test": "post",
        "collect-points": "get post",
        "collect-points/{point_id}": "patch delete",
        "collect-points:import": "post",
        "collect-point-matches": "get",
        "point-histories": "get",
        "point-histories/latest": "get",
        "point-histories:aggregate": "post",
    },
    "ledger": {
        "dataset-tables": "get post",
        "dataset-tables/{table_id}": "get patch delete",
        "dataset-tables/{table_id}/columns": "get post",
        "dataset-tables/{table_id}/columns/{column_id}": "patch delete",
        "dataset-tables/{table_id}/columns:reorder": "post",
        "dataset-tables/{table_id}/formula-functions": "get",
        "dataset-tables/{table_id}/formula:preview": "post",
        "dataset-tables/{table_id}/formula:validate": "post",
        "dataset-tables/{table_id}/records": "get post",
        "dataset-tables/{table_id}/records/{row_id}": "patch delete",
        "dataset-tables/{table_id}/latest": "get",
        "dataset-tables/{table_id}/series": "get",
    },
    "equipment": {
        "workshops": "get post",
        "workshops/{workshop_id}": "get patch delete",
        "rooms": "get post",
        "rooms/{room_id}": "get patch delete",
        "ac-units": "get post",
        "ac-units/{ac_unit_id}": "get patch delete",
    },
    "projects": {
        "dashboard-projects": "get post",
        "dashboard-projects/{project_id}": "get patch delete",
        "dashboard-projects/{project_id}/themes": "get post",
        "dashboard-projects/{project_id}/themes/{theme_id}": "patch delete",
        "dashboard-templates": "get post",
        "dashboard-templates/{template_id}": "get delete",
        "dashboard-templates/{template_id}:instantiate": "post",
    },
    "design": {
        "module-types": "get",
        "module-types/{module_type}": "get",
        "dashboards": "get post",
        "dashboards/{dashboard_id}": "get patch delete",
        "dashboards/{dashboard_id}/nodes": "post",
        "dashboard-nodes": "get",
        "dashboard-nodes/{node_id}": "get patch delete",
        "dashboards/{dashboard_id}:replace-layout": "post",
        "dashboards/{dashboard_id}:apply-node-edits": "post",
        "dashboards/{dashboard_id}/node-outlines": "get",
        "dashboards/{dashboard_id}/edit-receipts/{command_id}": "get",
        "dashboards/{dashboard_id}:duplicate": "post",
        "dashboards/{dashboard_id}:export": "post",
        "dashboards:import": "post",
    },
    "bindings": {
        "dashboard-bindings": "get",
        "dashboard-nodes/{node_id}/bindings": "post",
        "dashboard-bindings/{binding_id}": "patch delete",
    },
    "assets": {
        "assets": "get",
        "assets/kinds": "get",
        "assets/{asset_id}": "get patch",
        "assets:presign-upload": "post",
        "assets/{asset_id}:finalize": "post",
    },
    "modeling": {
        "modeling-operators": "get",
        "modeling-pipelines": "get post",
        "modeling-pipelines/{pipeline_id}": "get patch",
        "modeling-pipelines/{pipeline_id}:validate": "post",
        "modeling-pipelines/{pipeline_id}:run": "post",
        "modeling-runs": "get",
        "modeling-runs/{run_id}": "get",
        "modeling-runs/{run_id}/nodes/{node_id}": "get",
        "modeling-runs/{run_id}/operator-results": "get",
        "modeling-deployments": "get",
        "modeling-deployments/{deployment_id}": "get",
    },
    "reports": {
        "report-templates": "get post",
        "report-templates/{template_id}": "get put delete",
        "report-templates:validate": "post",
        "report-renders": "get post",
        "report-renders/{render_id}": "get",
        "report-schedules": "get post",
        "report-schedules/{schedule_id}": "put delete",
    },
    "publication": {
        "dashboards/{dashboard_id}:validate": "post",
        "dashboards/{dashboard_id}/publication": "get",
        "dashboards/{dashboard_id}:publish": "post",
        "dashboards/{dashboard_id}:unpublish": "post",
    },
}
_READ_POST = frozenset(
    {
        "browse_source",
        "browse_subtree",
        "test_source",
        "aggregate_history",
        "preview_formula",
        "validate_formula",
        "export_dashboard",
        "validate_dashboard",
    }
)


@lru_cache(maxsize=1)
def _authoring() -> dict[str, Any]:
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
        return (
            self.method == "get"
            or self.name.split(".")[1] in _READ_POST
            or self.name in {"reports.validate", "modeling.validate_pipeline"}
        )

    @property
    def keyed(self) -> bool:
        return mode(self.name, is_read_only=self.is_read_only) in {
            "task_receipt",
            "cached_receipt",
            "transactional_receipt",
        }

    def summary(self) -> dict[str, object]:
        return {
            "operation": self.name,
            "summary": self.spec["summary"],
            "tool": "platform_read" if self.is_read_only else "platform_write",
        }


class Catalog:
    """运行版本的路由契约，只记录已登记的方法和路径。"""

    def __init__(
        self, schema: Mapping[str, Any], guards: GuardIndex | None = None
    ) -> None:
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
                    short = spec["operationId"].split("_api_v1_")[0]
                    name = f"{group}.{short}"
                    if name in self.operations:
                        raise ValueError(f"重复的 MCP 操作 {name}")
                    self.operations[name] = Operation(name, path, method, spec)

    def discover(self, group: str, search: str) -> dict[str, object]:
        """按组和名称检索。Args: group, search。"""
        if group and group not in {*_GROUPS, "modules", "tools"}:
            raise ValueError("未知功能组")
        if not group and not search:
            return {
                "groups": list(_GROUPS),
                "searchAlso": ["modules", "tools"],
                "moduleHelp": (
                    "platform_describe(module_type=...) "
                    "或 platform_describe(node_id=...)"
                ),
            }
        items = [
            op.summary()
            for op in self.operations.values()
            if (not group or op.name.startswith(f"{group}."))
            and matches(
                search, [op.name, op.spec["summary"], *ALIASES.get(op.name, ())]
            )
        ]
        return {"operations": items, **extras(search, group, self.modules)}

    def lookup(self, name: str) -> Operation:
        if name not in self.operations:
            raise ValueError("未登记的操作，请先使用 platform_discover")
        return self.operations[name]

    def describe(
        self, name: str, *, should_include_output: bool = False
    ) -> dict[str, object]:
        """附带输入所引用的 schema。Args: name, should_include_output。"""
        op = self.lookup(name)
        detail = {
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
                "required"
                if op.keyed and not op.is_read_only
                else "unsupported"
            ),
        }
        detail["description"] = (
            op.spec.get("description", "").split("Args:")[0].strip()
        )
        detail["call"] = _call_shape(op, detail["body"])
        detail["result"] = _result_shape(name)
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
        detail["authorization"] = {
            "serviceGuards": self.guards.get((op.path, op.method)),
            "policy": "须满足服务权限组，并通过网关当前路由规则。",
        }
        if should_include_output:
            detail["responses"] = op.spec.get("responses", {})
        return {**detail, "components": {"schemas": self._references(detail)}}

    def _references(self, detail: dict[str, object]) -> dict[str, object]:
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


_MODULE_CONSUMERS = frozenset(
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


def _call_shape(op: Operation, body: object) -> dict[str, object]:
    """构建 MCP 实际调用的参数模板。Args: op, body。"""
    arguments: dict[str, object] = {"operation": op.name}
    for location in ("path", "query"):
        inputs = {
            p["name"]: p["schema"].get("default", f"<{p['name']}>")
            for p in op.spec.get("parameters", [])
            if p["in"] == location
        }
        if inputs:
            arguments[location] = inputs
    if body is not None:
        arguments["body"] = "<按 body 及 components.schemas 构造 JSON>"
    if op.keyed and not op.is_read_only:
        arguments["idempotency_key"] = "<本次操作的稳定唯一键>"
    return {"name": op.summary()["tool"], "arguments": arguments}


def _module_contract() -> dict[str, object]:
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
    if name == "design.list_module_types":
        return "模块摘要数组，每项含 type、display_name、category。"
    if name == "design.read_node_outline":
        return "结构对象，含版本、尺寸、节点清单与总数。"
    return "先检查 isError 和 http_status，业务载荷见 response.data。"

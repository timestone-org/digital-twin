"""检查手册在真实路由、选定节点和网关返回边界上的说明。"""

import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from platform_server.apps.assets.api import ROUTERS as ASSET_ROUTERS
from platform_server.apps.collect.api import ROUTERS as COLLECT_ROUTERS
from platform_server.apps.dashboard.api import ROUTERS as DASHBOARD_ROUTERS
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dataset.api import ROUTERS as DATASET_ROUTERS
from platform_server.apps.hvac.api import ROUTERS as HVAC_ROUTERS
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.gateway import Execute, request_operation
from platform_server.apps.mcp.manual import Describe, module_manual
from platform_server.apps.mcp.permissions import route_guards
from platform_server.apps.modeling.api import ROUTERS as MODELING_ROUTERS
from platform_server.apps.report.api import ROUTERS as REPORT_ROUTERS
from platform_server.apps.runtime_params.api import (
    ROUTERS as RUNTIME_PARAM_ROUTERS,
)

SCHEMA = Path(__file__).resolve().parents[2] / "openapi.json"


@pytest.fixture(scope="module")
def catalog() -> Catalog:
    app = FastAPI()
    for group in (
        HVAC_ROUTERS,
        DASHBOARD_ROUTERS,
        COLLECT_ROUTERS,
        DATASET_ROUTERS,
        MODELING_ROUTERS,
        RUNTIME_PARAM_ROUTERS,
        ASSET_ROUTERS,
        REPORT_ROUTERS,
    ):
        for route_set in group:
            app.include_router(route_set)
    return Catalog(json.loads(SCHEMA.read_text()), route_guards(app.routes))


@pytest.mark.parametrize(
    ("name", "code"),
    [
        ("design.read_dashboard", "dashboard:view"),
        ("design.replace_layout", "dashboard:edit"),
        ("design.create_dashboard", "dashboard:manage"),
        ("effects.list_plugins", "asset:view"),
        ("effects.import_plugin", "effect_plugin:manage"),
        ("effects.create_model_effect", "asset:manage"),
        ("runtime_params.update_collect_params", "collect:manage"),
    ],
)
def test_handbook_reports_permissions_from_its_business_route(
    catalog: Catalog, name: str, code: str
) -> None:
    assert catalog.describe(name)["authorization"]["serviceGuards"] == [
        {"codes": [code], "mode": "all"}
    ]


def test_every_registered_operation_declares_service_guards(
    catalog: Catalog,
) -> None:
    for name in catalog.operations:
        guards = catalog.describe(name)["authorization"]["serviceGuards"]
        assert guards, f"操作 {name} 缺少服务层权限声明"


def test_field_pages_report_actual_array_values_and_inherited_appearance(
    catalog: Catalog,
) -> None:
    modules = load_module_catalog()
    spec = modules.find("category-combo-chart").model_dump(by_alias=True)
    spec["chrome_keys"] = [item.model_dump() for item in modules.chrome_keys]
    node = {
        "id": "sample",
        "config_json": {"series": [{"width": 3}, {"width": 7}]},
    }

    def field(path: str):
        return module_manual(
            spec, node, Describe(module_type=spec["type"], field=path), catalog
        )

    assert field("series[].width")["configuredValue"] == [3, 7]
    assert field("series[1].width")["configuredValue"] == 7
    assert field("series[2].width")["configuredValue"] == {"is_set": False}
    assert field("__cardStyle.bg")["configuredValue"] == {"is_set": False}
    with pytest.raises(InputIssue, match="未知模块参数"):
        field("series[].misspelled")


@pytest.mark.parametrize(
    ("status", "body", "content_type", "expected"),
    [
        (
            200,
            b'{"data":{"id":"saved"}}',
            "application/json",
            {"data": {"id": "saved"}},
        ),
        (204, b"", "application/json", None),
        (
            403,
            b"upstream details",
            "text/plain",
            {"message": "网关返回 HTTP 403"},
        ),
    ],
)
async def test_forwarded_create_preserves_key_and_response(
    catalog: Catalog,
    status: int,
    body: bytes,
    content_type: str,
    expected: object,
) -> None:
    def edge(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == "/api/v1/platform/dashboard-projects"
        assert request.headers["Idempotency-Key"] == "one-command"
        assert json.loads(request.content) == {"name": "草稿"}
        return httpx.Response(
            status, content=body, headers={"Content-Type": content_type}
        )

    op = catalog.lookup("projects.create_project")
    args = Execute(
        operation=op.name, body={"name": "草稿"}, idempotency_key="one-command"
    )
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        outcome = await request_operation(client, op, args)
    assert outcome.status == status
    assert outcome.value == expected

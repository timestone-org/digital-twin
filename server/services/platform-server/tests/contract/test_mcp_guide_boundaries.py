"""检查手册在真实路由、选定节点和网关返回边界上的说明。"""

import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from platform_server.apps.dashboard.api.dashboards import router
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.gateway import Execute, request_operation
from platform_server.apps.mcp.manual import Describe, module_manual
from platform_server.apps.mcp.permissions import route_guards

SCHEMA = Path(__file__).resolve().parents[2] / "openapi.json"


@pytest.fixture(scope="module")
def catalog() -> Catalog:
    app = FastAPI()
    app.include_router(router)
    return Catalog(json.loads(SCHEMA.read_text()), route_guards(app.routes))


@pytest.mark.parametrize(
    ("name", "code"),
    [
        ("design.read_dashboard", "dashboard:view"),
        ("design.replace_layout", "dashboard:edit"),
        ("design.create_dashboard", "dashboard:manage"),
    ],
)
def test_handbook_reports_permissions_from_its_business_route(
    catalog: Catalog, name: str, code: str
) -> None:
    assert catalog.describe(name)["authorization"]["serviceGuards"] == [
        {"codes": [code], "mode": "all"}
    ]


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

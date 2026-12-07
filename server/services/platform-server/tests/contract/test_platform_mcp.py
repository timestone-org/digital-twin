"""校验 MCP 的目录、权限说明、部分读取与路由输入。"""

import json
from pathlib import Path

import httpx
import pytest

from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.gateway import Execute, request_operation
from platform_server.apps.mcp.manual import (
    Describe,
    assets_by_reference,
    module_manual,
)

DOC_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"
SCHEMA = Path(__file__).resolve().parents[2] / "openapi.json"


@pytest.fixture(scope="module")
def catalog() -> Catalog:
    return Catalog(json.loads(SCHEMA.read_text()))


def test_discovery_loads_raw_contracts_only_on_demand(catalog: Catalog) -> None:
    groups = catalog.discover("", "")
    assert {"design", "collection", "reports", "modeling"} <= set(
        groups["groups"]
    )
    assert "components" not in str(catalog.discover("bindings", "绑定"))
    detail = catalog.describe("bindings.create_binding")
    body = detail["body"]["$ref"].split("/")[-1]
    assert "field_key" in detail["components"]["schemas"][body]["required"]
    assert detail["idempotencyKey"] == "required"
    assert all("/internal" not in op.path for op in catalog.operations.values())
    assert all(
        not op.path.endswith(":write") for op in catalog.operations.values()
    )


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({"path": {"project_id": "../internal"}}, "路径参数"),
        ({"query": {"source_url": "unregistered"}}, "查询参数"),
        ({"body": {"name": "ignored"}}, "不接受 body"),
        ({"idempotency_key": "unsupported"}, "不支持"),
    ],
)
async def test_invalid_inputs_never_leave_the_adapter(
    catalog: Catalog, arguments: dict, message: str
) -> None:
    op = catalog.lookup("projects.read_project")
    arguments.setdefault("path", {"project_id": DOC_ID})
    async with httpx.AsyncClient() as client:
        with pytest.raises(ValueError, match=message):
            await request_operation(
                client, op, Execute(operation=op.name, **arguments)
            )


def test_all_operations_describe_their_mcp_call(catalog: Catalog) -> None:
    for name, op in catalog.operations.items():
        detail = catalog.describe(name, should_include_output=True)
        call = detail["call"]
        assert call["name"] == op.summary()["tool"]
        assert call["arguments"]["operation"] == name
        assert bool(call["arguments"].get("idempotency_key")) == (
            op.keyed and not op.is_read_only
        )
        assert "responses" in detail
    detail = catalog.describe("design.create_node")
    assert (
        detail["moduleContract"]["read"]["arguments"]["operation"]
        == "design.read_module_type"
    )


def test_node_update_header_does_not_promise_a_replay(catalog: Catalog) -> None:
    update = catalog.describe("design.update_node")
    assert update["recovery"]["mode"] == "verify_before_retry"
    replace = catalog.describe("design.replace_layout")
    assert replace["recovery"]["mode"] == "version_guarded"


def test_guide_matches_all_registered_modules_and_nested_documents(
    catalog: Catalog,
) -> None:
    modules = load_module_catalog()
    assert set(catalog.authoring["modules"]) == modules.known_types()
    for spec in modules.modules:
        manifest = spec.model_dump(by_alias=True)
        manifest.update(chrome_keys=[], field_types=[], binding_data_types=[])
        book = module_manual(
            manifest, None, Describe(module_type=spec.type), catalog
        )
        assert isinstance(book, dict)
        assert len(book["fields"]["config_schema"]) == len(spec.config_schema)
        assert {s["key"] for s in book["bindings"]["slots"]} == {
            s.key for s in spec.bindings
        }
        assert (
            book["examples"]["create"]["arguments"]["body"]["module_type"]
            == spec.type
        )
    twin = modules.find("twin-view").model_dump(by_alias=True)
    page = module_manual(
        twin,
        None,
        Describe(module_type="twin-view", field="twin.parts[].id"),
        catalog,
    )
    assert page["parameter"]["type"] == "string"


def test_discovery_and_reference_only_asset_return(catalog: Catalog) -> None:
    modules = load_module_catalog()
    catalog.modules = [m.model_dump() for m in modules.modules]
    assert catalog.discover("", "绑点")["operations"]
    assert (
        catalog.discover("", "截图")["tools"][0]["name"] == "dashboard_preview"
    )
    assert any(
        m["module_type"] == "category-combo-chart"
        for m in catalog.discover("", "折线图")["modules"]
    )
    assert catalog.discover("", "修改大屏标题")["modules"]
    assert assets_by_reference("data:image/png;base64,YQ==")[
        "asset_ref"
    ].startswith("sha256:")

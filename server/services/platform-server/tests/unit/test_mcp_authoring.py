"""覆盖节点读侧样本、候选与正式状态的边界。"""

import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest

from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.mcp import tools
from platform_server.apps.mcp.binding_status import probe_node
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.gateway import Execute
from platform_server.apps.mcp.manual import Describe, module_manual
from platform_server.apps.mcp.outline import select_nodes
from platform_server.apps.mcp.tools import ToolContext, invoke

_SCHEMAS = Path(__file__).resolve().parents[2] / "openapi.json"


@pytest.mark.parametrize(
    ("status", "data", "expected"),
    [
        (200, None, "no_sample"),
        (403, None, "permission_denied"),
        (503, None, "source_unavailable"),
        (
            200,
            {"ts": "2026-12-07T00:00:00Z", "quality": "ok", "value": 0},
            "sample_available",
        ),
    ],
)
async def test_point_probe_distinguishes_access_from_missing_sample(
    status: int, data: object, expected: str
) -> None:
    cat = Catalog(json.loads(_SCHEMAS.read_text()))

    def serve(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/point-histories/latest")
        return httpx.Response(status, json={"data": data})

    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(serve)
    ) as client:
        info = await probe_node(
            cat,
            client,
            {
                "bindings": [
                    {
                        "source_kind": "opcua",
                        "field_key": "value",
                        "node_key": "src:t",
                    }
                ]
            },
        )
    assert info["slots"][0]["state"] == expected


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("ds:meters:kw", "sample_available"),
        ("ds:unknown:kw", "table_not_resolved"),
        ("bad", "invalid_dataset_key"),
    ],
)
async def test_dataset_probe_uses_the_matched_table(
    code: str, expected: str
) -> None:
    cat = Catalog(json.loads(_SCHEMAS.read_text()))

    def serve(request: httpx.Request) -> httpx.Response:
        data = (
            {"items": [{"code": "meters", "id": "row"}]}
            if request.url.path.endswith("dataset-tables")
            else {"computed": {"kw": 0}, "ts": "2026-12-07T00:00:00Z"}
        )
        return httpx.Response(200, json={"data": data})

    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(serve)
    ) as client:
        info = await probe_node(
            cat,
            client,
            {
                "bindings": [
                    {
                        "source_kind": "dataset",
                        "field_key": "power",
                        "detail_json": {"dataset_key": code},
                    }
                ]
            },
        )
    assert info["slots"][0]["state"] == expected


def test_outline_places_children_relative_to_parent_and_preserves_total() -> (
    None
):
    parent = {
        "id": "p",
        "parent_id": None,
        "module_type": "container",
        "client_key": "panel",
        "x": 650,
        "y": 350,
        "w": 350,
        "h": 250,
    }
    child = {
        "id": "c",
        "parent_id": "p",
        "module_type": "chart",
        "client_key": "g",
        "x": 0,
        "y": 0,
        "w": 10,
        "h": 10,
    }
    doc = {"design_width": 1000, "design_height": 600, "nodes": [parent, child]}
    result = select_nodes(
        doc,
        Execute(
            operation="design.read_node_outline",
            region="bottom-right",
            module_type="chart",
        ),
    )
    assert result["nodes"] == [child]
    assert result["total_nodes"] == 2


def test_common_appearance_and_indexed_missing_fields() -> None:
    cat = Catalog(json.loads(_SCHEMAS.read_text()))
    module = load_module_catalog()
    spec = module.find("category-combo-chart").model_dump(by_alias=True)
    spec["chrome_keys"] = [x.model_dump() for x in module.chrome_keys]
    node = {
        "id": "test",
        "config_json": {"series": [{"width": 3}], "__cardStyle": {"bg": "red"}},
    }

    def field(path):
        return module_manual(
            spec, node, Describe(module_type=spec["type"], field=path), cat
        )

    assert field("__cardStyle.bg")["configuredValue"] == "red"
    assert field("series[9].width")["configuredValue"] == {"is_set": False}
    assert field("series[].width")["configuredValue"] == [3]
    with pytest.raises(InputIssue):
        field("series[].notAProperty")


def _guide_transport(identifier: str) -> httpx.MockTransport:
    modules = load_module_catalog()
    node = {
        "id": identifier,
        "parent_id": None,
        "module_type": "text-block",
        "client_key": "label",
        "x": 8,
        "y": 5,
        "w": 30,
        "h": 10,
        "config_json": {"text": "可读"},
    }
    spec = modules.find("text-block").model_dump(by_alias=True)

    def edge(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/node-outlines"):
            data = {
                "row_version": 4,
                "nodes": [
                    {k: v for k, v in node.items() if k != "config_json"}
                ],
                "design_width": 100,
                "design_height": 100,
            }
        elif request.url.path.endswith(identifier):
            data = node
        else:
            data = spec
        return httpx.Response(200, json={"data": data})

    return httpx.MockTransport(edge)


async def test_wire_guide_and_outline_select_only_requested_fields() -> None:
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    modules = load_module_catalog()
    identifier = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    async with httpx.AsyncClient(
        base_url="http://edge", transport=_guide_transport(identifier)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1), modules)
        response = await invoke(
            context,
            "platform_read",
            {
                "operation": "design.list_nodes",
                "view": "outline",
                "query": {"dashboard_id": identifier},
            },
        )
        assert (
            "config_json"
            not in json.loads(response["content"][0]["text"])["nodes"][0]
        )
        response = await invoke(
            context,
            "platform_describe",
            {"node_id": identifier, "field": "text"},
        )
        assert (
            json.loads(response["content"][0]["text"])["configuredValue"]
            == "可读"
        )
        with pytest.raises(InputIssue, match="view=outline"):
            await invoke(
                context,
                "platform_read",
                {
                    "operation": "design.list_nodes",
                    "region": "top-left",
                    "query": {"dashboard_id": identifier},
                },
            )


def _candidate_arguments(identifier: str) -> dict[str, object]:
    return {
        "dashboard_id": identifier,
        "focus_node_id": identifier,
        "probe_bindings": True,
        "diagnostics": True,
        "changes": {
            "expected_version": 4,
            "edits": [{"node_id": identifier, "set_config": {"text": "新"}}],
        },
    }


async def test_rendered_candidate_attaches_diff_and_inspection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))
    identifier = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    doc = {
        "row_version": 4,
        "nodes": [
            {
                "id": identifier,
                "module_type": "text-block",
                "bindings": [],
                "config_json": {"text": "旧"},
            }
        ],
    }

    def edge(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"data": doc})

    render = AsyncMock(
        return_value=[
            {"type": "text", "text": "candidate"},
            {"type": "image"},
            {"type": "text", "text": '{"issues":[]}'},
        ]
    )
    monkeypatch.setattr(tools, "render", render)
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        context = ToolContext(
            catalog, client, asyncio.Semaphore(1), load_module_catalog()
        )
        reply = await invoke(
            context, "dashboard_preview", _candidate_arguments(identifier)
        )
    assert not reply["structuredContent"]["persisted"]
    assert (
        reply["structuredContent"]["diff"][0]["changes"]["config_json.text"][
            "before"
        ]
        == "旧"
    )
    assert reply["structuredContent"]["binding_status"]["binding_count"] == 0
    assert doc["nodes"][0]["config_json"]["text"] == "旧"


async def test_archive_probe_reads_detail_and_isolates_missing_key() -> None:
    catalog = Catalog(json.loads(_SCHEMAS.read_text()))

    def edge(request: httpx.Request) -> httpx.Response:
        assert request.url.params["node_key"] == "src:meter"
        return httpx.Response(200, json={"data": {"value": 0}})

    archive = {"source_kind": "archive", "node_key": None, "field_key": "a"}
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        info = await probe_node(
            catalog,
            client,
            {
                "bindings": [
                    {**archive, "detail_json": {"node_key": "src:meter"}},
                    {**archive, "field_key": "b"},
                ]
            },
        )
    assert [slot["state"] for slot in info["slots"]] == [
        "sample_available",
        "invalid_node_key",
    ]


async def test_timeout_in_optional_probe_preserves_preview_and_prior_slots(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    identifier = "891d0394-e0b2-41f1-b4a1-a65ba88bcfe4"
    node = {
        "id": identifier,
        "module_type": "text-block",
        "config_json": {},
        "bindings": [
            {"field_key": "a", "source_kind": "static"},
            {"field_key": "b", "source_kind": "opcua", "node_key": "src:b"},
        ],
    }

    def edge(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/point-histories/latest"):
            raise httpx.ReadTimeout("slow archive")
        return httpx.Response(
            200, json={"data": {"row_version": 4, "nodes": [node]}}
        )

    monkeypatch.setattr(
        tools,
        "render",
        AsyncMock(
            return_value=[
                {"type": "image"},
                {"type": "text", "text": "{}"},
            ]
        ),
    )
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(edge)
    ) as client:
        context = ToolContext(
            Catalog(json.loads(_SCHEMAS.read_text())),
            client,
            asyncio.Semaphore(1),
            load_module_catalog(),
        )
        reply = await invoke(
            context, "dashboard_preview", _candidate_arguments(identifier)
        )
    assert reply["content"][0]["type"] == "image"
    status = reply["structuredContent"]["binding_status"]
    assert status["truncated"]
    assert status["slots"] == [{"slot": "a", "state": "static_value"}]

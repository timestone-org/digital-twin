"""验证 DT-18 批量台账最新值注册与 DT-05 绑定探测分页、过滤及状态细化契约。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from platform_server.apps.mcp.binding_status import ProbeOptions, probe_node
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.tools import ToolContext, invoke

_SCHEMAS = Path(__file__).resolve().parents[2] / "openapi.json"  # 契约文件路径


def test_dt18_batch_latest_is_registered_as_read_only_operation() -> None:
    """验证多台账批量最新值接口已注册到只读 MCP 目录并带查看权限。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text(encoding="utf-8")))
    discovered = catalog.discover("ledger", "批量")
    names = [item["operation"] for item in discovered["operations"]]
    assert "ledger.read_batch_latest" in names
    detail = catalog.describe(
        "ledger.read_batch_latest", should_include_output=True
    )
    assert detail["tool"] == "platform_read"
    assert detail["method"] == "POST"
    assert detail["pathTemplate"].endswith("/dataset-tables:batch-latest")
    assert detail["recovery"]["mode"] == "read"
    assert detail["idempotencyKey"] == "unsupported"
    body_ref = detail["body"]["$ref"].split("/")[-1]
    codes_schema = detail["components"]["schemas"][body_ref]["properties"][
        "codes"
    ]
    assert codes_schema["minItems"] == 1
    assert codes_schema["maxItems"] == 100


async def test_dt18_batch_latest_handles_multi_empty_unknown_dup_and_403() -> (
    None
):
    """验证批量台账最新值覆盖多表、空表、未知/重复编码与权限不足场景。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text(encoding="utf-8")))
    mode = {"deny": False}

    def serve(request: httpx.Request) -> httpx.Response:
        """模拟平台批量最新值接口返回多表结果或 403 拒绝。Args: request。"""
        assert request.method == "POST"
        assert request.url.path.endswith("/dataset-tables:batch-latest")
        if mode["deny"]:
            return httpx.Response(
                403, json={"code": 40106, "message": "缺少 dataset:view 权限"}
            )
        payload = json.loads(request.content)
        assert payload == {"codes": ["t_ok", "t_empty", "t_missing", "t_ok"]}
        return httpx.Response(
            200,
            json={
                "code": 0,
                "message": "ok",
                "data": {
                    "items": [
                        {
                            "code": "t_ok",
                            "ts": "2026-12-22T01:00:00Z",
                            "values": {"steam": "12.5"},
                            "computed": {},
                            "column_keys": ["steam"],
                            "is_missing": False,
                        },
                        {
                            "code": "t_empty",
                            "ts": None,
                            "values": {},
                            "computed": {},
                            "column_keys": ["steam"],
                            "is_missing": False,
                        },
                        {
                            "code": "t_missing",
                            "is_missing": True,
                        },
                    ]
                },
            },
        )

    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(serve)
    ) as client:
        context = ToolContext(catalog, client, asyncio.Semaphore(1))
        args = {
            "operation": "ledger.read_batch_latest",
            "body": {"codes": ["t_ok", "t_empty", "t_missing", "t_ok"]},
        }
        with pytest.raises(ValueError, match="读写工具"):
            await invoke(context, "platform_write", args)
        reply = await invoke(context, "platform_read", args)
        assert not reply["isError"]
        items = json.loads(reply["content"][0]["text"])["response"]["data"][
            "items"
        ]
        assert [item["code"] for item in items] == [
            "t_ok",
            "t_empty",
            "t_missing",
        ]
        assert items[1]["ts"] is None
        assert items[2]["is_missing"] is True
        mode["deny"] = True
        denied = await invoke(context, "platform_read", args)
        assert denied["isError"]
        assert denied["structuredContent"]["error"]["http_status"] == 403


async def test_dt05_probe_node_paginates_all_36_bindings_without_loss() -> None:
    """验证固定版本 36 条绑定分页遍历无遗漏、无重复。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text(encoding="utf-8")))
    bindings = [
        {
            "id": f"b-{index:02d}",
            "field_key": f"nodeValues[{index}].value",
            "source_kind": "static",
            "static_value_json": index,
        }
        for index in range(36)
    ]
    node = {"id": "n-1", "module_type": "twin-2d-view", "bindings": bindings}
    collected: list[str] = []
    offset = 0
    async with httpx.AsyncClient(base_url="http://edge") as client:
        while True:
            page = await probe_node(
                catalog,
                client,
                node,
                options=ProbeOptions(offset=offset, limit=10),
            )
            collected.extend(str(slot["slot"]) for slot in page["slots"])
            if not page["has_more"]:
                break
            offset = int(page["next_offset"])
    assert len(collected) == 36
    assert len(set(collected)) == 36
    assert set(collected) == {f"nodeValues[{i}].value" for i in range(36)}


async def test_dt05_filters_by_entity_and_distinguishes_all_states() -> None:
    """验证按实体过滤 1 号锅炉压力并区分质量差、陈旧、静态与归档来源。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text(encoding="utf-8")))
    twin2d: dict[str, Any] = {
        "styles": [
            {
                "id": "boiler",
                "slots": [
                    {"key": "pressure", "label": "产汽压力", "kind": "live"},
                    {"key": "flow", "label": "瞬时流量", "kind": "live"},
                ],
                "prims": [
                    {
                        "id": "p1",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "pressure"},
                    },
                    {
                        "id": "p2",
                        "kind": "txt",
                        "src": {"kind": "slot", "slot": "flow"},
                    },
                ],
                "variants": [],
            }
        ],
        "nodes": [
            {"id": "b1", "styleId": "boiler", "label": "1号锅炉"},
            {"id": "b2", "styleId": "boiler", "label": "2号锅炉"},
        ],
        "edges": [],
    }
    node: dict[str, Any] = {
        "id": "mod-1",
        "module_type": "twin-2d-view",
        "config_json": {"twin2d": twin2d},
        "bindings": [
            {
                "id": "1",
                "field_key": "nodeValues[0].value",
                "source_kind": "opcua",
                "node_key": "src:b1_p",
            },
            {
                "id": "2",
                "field_key": "nodeValues[1].value",
                "source_kind": "opcua",
                "node_key": "src:b1_f",
            },
            {
                "id": "3",
                "field_key": "nodeValues[2].value",
                "source_kind": "dataset",
                "detail_json": {"dataset_key": "ds:steam:p2"},
            },
            {
                "id": "4",
                "field_key": "nodeValues[3].value",
                "source_kind": "computed",
                "compute_json": {
                    "op": "sum",
                    "inputs": ["nodeValues[0].value"],
                },
            },
            {
                "id": "5",
                "field_key": "nodeStatus[0].status",
                "source_kind": "static",
                "static_value_json": "active",
            },
        ],
    }

    def serve(request: httpx.Request) -> httpx.Response:
        """按点位与批量台账路径返回质量差、正常归档及陈旧台账样例。

        Args: request。
        """
        if request.url.path.endswith("/point-histories/latest"):
            key = request.url.params["node_key"]
            if key == "src:b1_p":
                return httpx.Response(
                    200,
                    json={
                        "data": {
                            "ts": "2026-12-22T01:00:00Z",
                            "quality": "good",
                            "value": 1.234,
                        }
                    },
                )
            return httpx.Response(
                200,
                json={
                    "data": {
                        "ts": "2026-12-22T01:00:00Z",
                        "quality": "bad_sensor",
                        "value": 9.9,
                    }
                },
            )
        assert request.url.path.endswith("/dataset-tables:batch-latest")
        return httpx.Response(
            200,
            json={
                "data": {
                    "items": [
                        {
                            "code": "steam",
                            "collect_mode": "aggregate",
                            "collect_interval_ms": 60_000,
                            "is_enabled": True,
                            "ts": "2026-12-22T00:00:00Z",
                            "values": {"p2": "2.50"},
                            "computed": {},
                            "column_keys": ["p2"],
                            "is_missing": False,
                        }
                    ]
                }
            },
        )

    now_ms = 1_797_901_200_000
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(serve)
    ) as client:
        only_p1 = await probe_node(
            catalog,
            client,
            node,
            options=ProbeOptions(
                authoring=catalog.authoring,
                entity_id="b1::pressure",
                now_ms=now_ms,
            ),
        )
        assert only_p1["matched_count"] == 1
        assert only_p1["slots"][0]["slot"] == "nodeValues[0].value"
        assert only_p1["slots"][0]["state"] == "sample_available"
        assert only_p1["slots"][0]["source"] == "latest_archive"
        assert only_p1["slots"][0]["is_realtime"] is False
        assert only_p1["slots"][0]["entity_id"] == "b1::pressure"

        all_slots = await probe_node(
            catalog,
            client,
            node,
            options=ProbeOptions(
                authoring=catalog.authoring,
                limit=10,
                now_ms=now_ms,
            ),
        )
        by_slot = {slot["slot"]: slot for slot in all_slots["slots"]}
        assert by_slot["nodeValues[1].value"]["state"] == "bad_quality"
        assert by_slot["nodeValues[2].value"]["state"] == "stale"
        assert by_slot["nodeValues[2].value"]["is_stale"] is True
        assert by_slot["nodeValues[3].value"]["state"] == "computed_not_probed"
        assert by_slot["nodeStatus[0].status"]["state"] == "static_value"
        assert by_slot["nodeStatus[0].status"]["value"] == "active"


async def test_dt05_dataset_permission_denied_does_not_leak_values() -> None:
    """验证台账批量最新值 403 时显式标为 permission_denied 且不泄露数值。"""
    catalog = Catalog(json.loads(_SCHEMAS.read_text(encoding="utf-8")))

    def serve(_request: httpx.Request) -> httpx.Response:
        """返回 403 无权限响应。Args: _request。"""
        return httpx.Response(403, json={"code": 40106, "message": "无权"})

    node = {
        "id": "mod-1",
        "bindings": [
            {
                "id": "d1",
                "field_key": "nodeValues[0].value",
                "source_kind": "dataset",
                "detail_json": {"dataset_key": "ds:secret:val"},
            }
        ],
    }
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(serve)
    ) as client:
        report = await probe_node(catalog, client, node)
    slot = report["slots"][0]
    assert slot["state"] == "permission_denied"
    assert "value" not in slot

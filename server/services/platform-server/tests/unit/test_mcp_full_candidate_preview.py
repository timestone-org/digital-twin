"""验证 dashboard_preview 一次预演完整候选画面与保存一致（DT-11）。"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock

import httpx
import pytest

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.services.module_catalog import (
    load_module_catalog,
)
from platform_server.apps.dashboard.services.presenters import (
    to_dashboard_out,
    to_node_out,
)
from platform_server.apps.dashboard.services.state import load_state
from platform_server.apps.mcp import tools
from platform_server.apps.mcp.candidates import (
    FullCandidate,
    apply_full_candidate,
)
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.feedback import InputIssue
from platform_server.apps.mcp.tools import ToolContext, invoke
from platform_server.settings import API_PREFIX
from unit.dashboard_sqlite import dashboard_sqlite_session

SCHEMA_PATH = (
    Path(__file__).resolve().parents[2] / "openapi.json"
)  # 平台接口契约文件路径
SOURCE_ID = "0198f0c0-5555-7555-8555-555555555555"  # 模拟采集源标识


def _catalog() -> Catalog:
    """加载平台 OpenAPI 契约构建 MCP 操作目录。"""
    return Catalog(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))


async def test_full_candidate_preview_covers_all_changes_with_zero_writes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单次预览覆盖增删改节点、改绑、主题与联动，严禁落库/改缩略图/发布。

    Args: monkeypatch。
    """
    dashboard_id = str(uuid7())
    keep_node_id = str(uuid7())
    drop_node_id = str(uuid7())
    base_doc: dict[str, Any] = {
        "id": dashboard_id,
        "name": "旧标题",
        "description": None,
        "design_width": 1920,
        "design_height": 1080,
        "row_version": 7,
        "is_public": False,
        "public_token": None,
        "theme_json": {"__base": "dark-tech"},
        "chrome_json": {"card": {"borderStyle": "solid"}, "interactions": []},
        "nodes": [
            {
                "id": keep_node_id,
                "dashboard_id": dashboard_id,
                "parent_id": None,
                "client_key": "card_keep",
                "module_type": "data-card",
                "x": 40,
                "y": 40,
                "w": 400,
                "h": 220,
                "z_index": 1,
                "is_visible": True,
                "config_json": {
                    "title": "旧卡片",
                    "cells": [{"label": "压力"}],
                },
                "bindings": [
                    {
                        "id": str(uuid7()),
                        "node_id": keep_node_id,
                        "field_key": "cells[0].value",
                        "source_kind": "opcua",
                        "node_key": f"{SOURCE_ID}:old_p",
                        "static_value_json": None,
                        "compute_json": None,
                        "detail_json": None,
                        "transform_json": None,
                    }
                ],
            },
            {
                "id": drop_node_id,
                "dashboard_id": dashboard_id,
                "parent_id": None,
                "client_key": "card_drop",
                "module_type": "data-card",
                "x": 500,
                "y": 40,
                "w": 300,
                "h": 180,
                "z_index": 2,
                "is_visible": True,
                "config_json": {"title": "待删除"},
                "bindings": [],
            },
        ],
    }

    seen_requests: list[tuple[str, str]] = []

    def mock_edge(request: httpx.Request) -> httpx.Response:
        """拦截下游请求并断言仅发生只读 GET 大屏查询。Args: request。"""
        seen_requests.append((request.method, request.url.path))
        assert request.method == "GET"
        assert request.url.path == f"{API_PREFIX}/dashboards/{dashboard_id}"
        return httpx.Response(200, json={"data": base_doc})

    rendered_docs: list[dict[str, Any]] = []

    async def fake_render(
        document: dict[str, Any],
        _view: str,
        _edge: str,
        options: Any = None,
    ) -> list[dict[str, object]]:
        """捕获送入渲染器的候选文档并返回模拟 PNG 载荷。

        Args: document, _view, _edge, options。
        """
        rendered_docs.append(document)
        assert options is not None
        assert options.sample_values == {f"{SOURCE_ID}:new_p": 1.65}
        return [
            {"type": "text", "text": "未保存候选，基础版本 7。"},
            {"type": "image", "mimeType": "image/png", "data": "iVBORw0KGgo="},
            {"type": "text", "text": json.dumps({"issue_count": 0})},
        ]

    monkeypatch.setattr(tools, "render", AsyncMock(side_effect=fake_render))
    async with httpx.AsyncClient(
        base_url="http://edge", transport=httpx.MockTransport(mock_edge)
    ) as client:
        context = ToolContext(
            _catalog(), client, asyncio.Semaphore(1), load_module_catalog()
        )
        reply = await invoke(
            context,
            "dashboard_preview",
            {
                "dashboard_id": dashboard_id,
                "sample_values": {f"{SOURCE_ID}:new_p": 1.65},
                "candidate": {
                    "expected_version": 7,
                    "dashboard": {
                        "name": "新标题",
                        "theme_json": {"__base": "cockpit-glass"},
                        "chrome_json": {
                            "card": {"borderStyle": "glow"},
                            "interactions": [
                                {
                                    "id": "r1",
                                    "source": {
                                        "nodeId": keep_node_id,
                                        "event": "click",
                                    },
                                    "action": {
                                        "type": "toggle",
                                        "targets": [drop_node_id],
                                    },
                                }
                            ],
                        },
                    },
                    "edits": [
                        {
                            "node_id": keep_node_id,
                            "set_config": {"title": "新卡片"},
                            "geometry": {"x": 80, "y": 90},
                        }
                    ],
                    "remove_node_ids": [drop_node_id],
                    "add_nodes": [
                        {
                            "temp_id": "added_kpi",
                            "module_type": "data-card",
                            "x": 1700,
                            "y": 60,
                            "w": 360,
                            "h": 200,
                            "config_json": {"title": "新增卡"},
                        }
                    ],
                    "binding_changes": [
                        {
                            "node_id": keep_node_id,
                            "field_key": "cells[0].value",
                            "action": "upsert",
                            "source_kind": "opcua",
                            "node_key": f"{SOURCE_ID}:new_p",
                        },
                        {
                            "node_id": "added_kpi",
                            "field_key": "value",
                            "action": "upsert",
                            "source_kind": "static",
                            "static_value_json": 99.5,
                        },
                    ],
                },
            },
        )

    assert reply["isError"] is False
    assert seen_requests == [("GET", f"{API_PREFIX}/dashboards/{dashboard_id}")]
    structured = cast(dict[str, Any], reply["structuredContent"])
    assert structured["base_version"] == 7
    assert structured["persisted"] is False
    assert structured["sample_value_count"] == 1
    summary = cast(dict[str, Any], structured["change_summary"])
    assert len(summary["added_nodes"]) == 1
    assert summary["removed_nodes"] == [drop_node_id]
    assert summary["updated_nodes"] == [keep_node_id]
    assert len(summary["binding_changes"]) == 2
    assert set(summary["metadata_fields"]) == {
        "name",
        "theme_json",
        "chrome_json",
    }
    warnings = cast(list[str], structured["warnings"])
    assert any("超出画布设计边界" in item for item in warnings)
    assert any("目标节点不在候选画布内" in item for item in warnings)

    rendered = rendered_docs[0]
    assert rendered["is_public"] is False
    assert rendered["public_token"] is None
    assert rendered["theme_json"] == {"__base": "cockpit-glass"}
    assert len(rendered["nodes"]) == 2
    assert len(base_doc["nodes"]) == 2
    assert base_doc["name"] == "旧标题"


async def test_full_candidate_matches_saved_sqlite_and_version() -> None:
    """验证预览候选与落库保存后回读文档的节点、绑定、主题与联动完全一致。"""
    catalog = load_module_catalog()
    async with dashboard_sqlite_session() as session:
        now = datetime.now(UTC)
        project = DashboardProject(
            id=uuid7(), name="一致项目", created_at=now, updated_at=now
        )
        dashboard = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="锅炉屏",
            row_version=1,
            design_width=1920,
            design_height=1080,
            theme_json={"__base": "dark-tech"},
            chrome_json={"interactions": []},
            created_at=now,
            updated_at=now,
        )
        keep_node = DashboardNode(
            id=uuid7(),
            dashboard_id=dashboard.id,
            module_type="data-card",
            x_px=40,
            y_px=40,
            width_px=300,
            height_px=180,
            z_index=1,
            config_json={"title": "压力卡"},
            created_at=now,
            updated_at=now,
        )
        session.add(project)
        await session.flush()
        session.add(dashboard)
        await session.flush()
        session.add(keep_node)
        await session.flush()

        before_state = await load_state(session, dashboard.id)
        before_doc = to_dashboard_out(
            dashboard,
            nodes=[
                to_node_out(node, bindings=before_state.bindings_of(node.id))
                for node in before_state.nodes
            ],
        ).model_dump(mode="json", by_alias=True)
        new_node_id = uuid7()
        spec = FullCandidate.model_validate(
            {
                "expected_version": 1,
                "dashboard": {
                    "theme_json": {"__base": "cockpit-glass"},
                    "chrome_json": {
                        "interactions": [
                            {
                                "id": "rule-1",
                                "source": {
                                    "nodeId": str(keep_node.id),
                                    "event": "click",
                                },
                                "action": {
                                    "type": "toggle",
                                    "targets": [str(new_node_id)],
                                },
                            }
                        ]
                    },
                },
                "add_nodes": [
                    {
                        "temp_id": "n2",
                        "id": str(new_node_id),
                        "module_type": "data-card",
                        "x": 400,
                        "y": 40,
                        "w": 300,
                        "h": 180,
                        "z_index": 2,
                        "config_json": {"title": "新增流量卡"},
                    }
                ],
                "binding_changes": [
                    {
                        "node_id": str(new_node_id),
                        "field_key": "value",
                        "action": "upsert",
                        "source_kind": "opcua",
                        "node_key": f"{SOURCE_ID}:flow_1",
                    }
                ],
            }
        )
        preview_res = apply_full_candidate(before_doc, spec, catalog)

        dashboard.theme_json = {"__base": "cockpit-glass"}
        dashboard.chrome_json = {
            "interactions": [
                {
                    "id": "rule-1",
                    "source": {"nodeId": str(keep_node.id), "event": "click"},
                    "action": {
                        "type": "toggle",
                        "targets": [str(new_node_id)],
                    },
                }
            ]
        }
        added_model = DashboardNode(
            id=new_node_id,
            dashboard_id=dashboard.id,
            module_type="data-card",
            x_px=400,
            y_px=40,
            width_px=300,
            height_px=180,
            z_index=2,
            config_json={"title": "新增流量卡"},
            created_at=now,
            updated_at=now,
        )
        session.add(added_model)
        await session.flush()
        session.add(
            DashboardBinding(
                id=uuid7(),
                node_id=new_node_id,
                field_key="value",
                source_kind="opcua",
                node_key=f"{SOURCE_ID}:flow_1",
            )
        )
        await session.flush()

        saved_state = await load_state(session, dashboard.id)
        saved_doc = to_dashboard_out(
            dashboard,
            nodes=[
                to_node_out(node, bindings=saved_state.bindings_of(node.id))
                for node in saved_state.nodes
            ],
        ).model_dump(mode="json", by_alias=True)
        assert preview_res.document["theme_json"] == saved_doc["theme_json"]
        assert preview_res.document["chrome_json"] == saved_doc["chrome_json"]
        preview_nodes = {
            n["id"]: (
                n["x"],
                n["y"],
                n["w"],
                n["h"],
                n["config_json"],
                [(b["field_key"], b["node_key"]) for b in n["bindings"]],
            )
            for n in preview_res.document["nodes"]
        }
        saved_nodes = {
            n["id"]: (
                n["x"],
                n["y"],
                n["w"],
                n["h"],
                n["config_json"],
                [(b["field_key"], b["node_key"]) for b in n["bindings"]],
            )
            for n in saved_doc["nodes"]
        }
        assert preview_nodes == saved_nodes

        bad_spec = spec.model_copy(update={"expected_version": 99})
        with pytest.raises(InputIssue):
            apply_full_candidate(before_doc, bad_spec, catalog)


def test_full_candidate_shared_interaction_and_style_impact_rules() -> None:
    """验证全量候选复用共享联动引用与共享样式多设备警告。"""
    catalog = load_module_catalog()
    dashboard_id = str(uuid7())
    twin_node_id = str(uuid7())
    modal_node_id = str(uuid7())
    base_doc: dict[str, Any] = {
        "id": dashboard_id,
        "name": "共享规则屏",
        "design_width": 1920,
        "design_height": 1080,
        "row_version": 3,
        "theme_json": {},
        "chrome_json": {"interactions": []},
        "nodes": [
            {
                "id": twin_node_id,
                "dashboard_id": dashboard_id,
                "parent_id": None,
                "client_key": "twin-main",
                "module_type": "twin-2d-view",
                "x": 0,
                "y": 0,
                "w": 900,
                "h": 600,
                "z_index": 1,
                "is_visible": True,
                "config_json": {
                    "twin2d": {
                        "styles": [
                            {
                                "id": "boiler",
                                "name": "锅炉",
                                "slots": [
                                    {
                                        "key": "pressure",
                                        "label": "压力",
                                        "kind": "live",
                                    }
                                ],
                                "prims": [
                                    {
                                        "id": "p_lbl",
                                        "kind": "txt",
                                        "src": {
                                            "kind": "slot",
                                            "slot": "pressure",
                                        },
                                        "at": {
                                            "kind": "abs",
                                            "left": 10,
                                            "top": 10,
                                        },
                                    }
                                ],
                                "variants": [],
                            }
                        ],
                        "nodes": [
                            {"id": "b1", "styleId": "boiler", "label": "1号"},
                            {"id": "b2", "styleId": "boiler", "label": "2号"},
                        ],
                        "edges": [],
                    }
                },
                "bindings": [],
            },
            {
                "id": modal_node_id,
                "dashboard_id": dashboard_id,
                "parent_id": None,
                "client_key": "info-modal",
                "module_type": "text-block",
                "x": 100,
                "y": 100,
                "w": 300,
                "h": 120,
                "z_index": 2,
                "is_visible": True,
                "config_json": {"text": "说明"},
                "bindings": [],
            },
        ],
    }
    spec = FullCandidate.model_validate(
        {
            "expected_version": 3,
            "dashboard": {
                "chrome_json": {
                    "interactions": [
                        {
                            "source": {"nodeId": "twin-main"},
                            "action": {
                                "type": "openModal",
                                "target": "info-modal",
                            },
                        },
                        {
                            "source": {"nodeId": "missing-source"},
                            "action": {
                                "type": "setActive",
                                "groups": [
                                    {"targets": ["info-modal", "ghost-node"]}
                                ],
                            },
                        },
                        {
                            "source": {"nodeId": "twin-main"},
                            "action": {
                                "type": "openModal",
                                "target": "ghost-modal",
                            },
                        },
                    ]
                }
            },
            "edits": [
                {
                    "node_id": twin_node_id,
                    "twin2d_ops": [
                        {
                            "target": "style_prim",
                            "style_id": "boiler",
                            "prim_id": "p_lbl",
                            "patch": {"at": {"top": 42}},
                        }
                    ],
                }
            ],
        }
    )
    preview_result = apply_full_candidate(base_doc, spec, catalog)
    assert not hasattr(preview_result, "binding_remaps")
    assert not hasattr(preview_result, "impacts")
    assert not any("twin-main" in item for item in preview_result.warnings)
    assert not any("info-modal" in item for item in preview_result.warnings)
    assert any(
        "源节点不在候选画布内：missing-source" in item
        for item in preview_result.warnings
    )
    assert any(
        "目标节点不在候选画布内：ghost-node" in item
        for item in preview_result.warnings
    )
    assert any(
        "目标节点不在候选画布内：ghost-modal" in item
        for item in preview_result.warnings
    )
    assert any(
        "共享 2D 样式 boiler 修改将影响 2 台设备" in item
        for item in preview_result.warnings
    )

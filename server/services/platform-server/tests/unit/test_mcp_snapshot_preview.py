"""验证快照基线预览的节点几何线形转换、更新时间回填与不可变性契约。"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import uuid
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from PIL import Image

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.snapshot import SnapshotCreateIn
from platform_server.apps.dashboard.services import (
    dashboard_service,
    load_module_catalog,
    snapshot_service,
)
from platform_server.apps.mcp import preview as mcp_preview
from platform_server.apps.mcp import tools as mcp_tools
from platform_server.apps.mcp.catalog import Catalog
from unit.dashboard_sqlite import dashboard_sqlite_session

SCHEMA_PATH = (
    Path(__file__).resolve().parents[2] / "openapi.json"
)  # 平台接口契约文件路径


def _encode_png(
    width: int,
    height: int,
    fill: tuple[int, int, int, int],
) -> bytes:
    """使用 Pillow 编码纯色 RGBA 测试 PNG 字节流。

    Args: width, height, fill。
    """
    image = Image.new("RGBA", (width, height), color=fill)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


@pytest.mark.asyncio
async def test_snapshot_compare_preview_translates_node_geometry_and_timestamp(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证快照基线预览将内部几何键转为线形键、回填时间戳且不改写原快照。

    Args: monkeypatch。
    """
    now = datetime(2026, 12, 20, 8, 30, 0, tzinfo=UTC)
    async with dashboard_sqlite_session() as session:
        project = DashboardProject(
            id=uuid7(), name="视觉对比项目", created_at=now, updated_at=now
        )
        session.add(project)
        await session.flush()
        dash = Dashboard(
            id=uuid7(),
            project_id=project.id,
            name="快照预览大屏",
            design_width=1920,
            design_height=1080,
            row_version=2,
            created_at=now,
            updated_at=now,
        )
        session.add(dash)
        await session.flush()
        node_main = DashboardNode(
            id=uuid7(),
            dashboard_id=dash.id,
            client_key="kpi-main",
            module_type="data-card",
            x_px=120,
            y_px=80,
            width_px=400,
            height_px=250,
            z_index=1,
            config_json={"title": "主卡片"},
            created_at=now,
            updated_at=now,
        )
        node_origin = DashboardNode(
            id=uuid7(),
            dashboard_id=dash.id,
            client_key="kpi-origin",
            module_type="text-card",
            x_px=0,
            y_px=0,
            width_px=200,
            height_px=100,
            z_index=2,
            config_json={"title": "原点卡片"},
            created_at=now,
            updated_at=now,
        )
        session.add_all([node_main, node_origin])
        await session.flush()
        binding = DashboardBinding(
            id=uuid7(),
            node_id=node_main.id,
            field_key="cellValues[0].value",
            source_kind="static",
            static_value_json=42,
            created_at=now,
            updated_at=now,
        )
        session.add(binding)
        await session.flush()
        snap_summary = await snapshot_service.create_manual_snapshot(
            session,
            dashboard_id=dash.id,
            payload=SnapshotCreateIn(label="基线"),
            caller_id=uuid7(),
        )
        snap_detail = await snapshot_service.get_snapshot(
            session, dashboard_id=dash.id, snapshot_id=snap_summary.id
        )
        dash_out = await dashboard_service.present_dashboard(session, dash)

    dash_payload = dash_out.model_dump(mode="json", by_alias=True)
    snap_payload = snap_detail.model_dump(mode="json", by_alias=True)
    original_snap_doc = deepcopy(snap_payload["document_json"])
    sample_png = _encode_png(4, 3, (12, 24, 36, 255))
    captured_payloads: list[dict[str, Any]] = []

    async def _handler(request: httpx.Request) -> httpx.Response:
        """返回真实序列化后的大屏与快照详情响应。Args: request。"""
        await asyncio.sleep(0)
        if request.url.path.endswith(f"/dashboards/{dash.id}"):
            return httpx.Response(
                200, json={"code": 0, "message": "ok", "data": dash_payload}
            )
        if request.url.path.endswith(f"/snapshots/{snap_detail.id}"):
            return httpx.Response(
                200, json={"code": 0, "message": "ok", "data": snap_payload}
            )
        return httpx.Response(404, json={"code": 404, "message": "not found"})

    async def _fake_browser(raw: bytes) -> bytes:
        """记录传给浏览器的渲染载荷并返回固定测试图。Args: raw。"""
        captured_payloads.append(json.loads(raw.decode("utf-8")))
        return json.dumps(
            {
                "png": base64.b64encode(sample_png).decode("ascii"),
                "visual": {"visible_nodes": 2, "issues": []},
            }
        ).encode("utf-8")

    monkeypatch.setattr(mcp_preview, "_browser", _fake_browser)
    catalog = Catalog(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_handler), base_url="http://edge.test"
    ) as client:
        tool_context = mcp_tools.ToolContext(
            catalog=catalog,
            client=client,
            preview_slots=asyncio.Semaphore(2),
            modules=load_module_catalog(),
        )
        reply = await mcp_tools.invoke(
            tool_context,
            "dashboard_preview",
            {
                "dashboard_id": str(dash.id),
                "viewport": "1080p",
                "compare_snapshot_id": str(snap_detail.id),
            },
        )

    assert reply["isError"] is False
    assert len(captured_payloads) == 2
    target_doc = cast(dict[str, Any], captured_payloads[0]["document"])
    base_doc = cast(dict[str, Any], captured_payloads[1]["document"])
    assert target_doc["nodes"][0]["x"] == 120
    assert base_doc["id"] == str(dash.id)
    assert base_doc["row_version"] == snap_payload["row_version"]
    assert base_doc["updated_at"] == snap_payload["created_at"]
    base_nodes = {
        node["client_key"]: node
        for node in cast(list[dict[str, Any]], base_doc["nodes"])
    }
    main_node = base_nodes["kpi-main"]
    origin_node = base_nodes["kpi-origin"]
    assert (
        main_node["x"],
        main_node["y"],
        main_node["w"],
        main_node["h"],
    ) == (120, 80, 400, 250)
    assert (
        origin_node["x"],
        origin_node["y"],
        origin_node["w"],
        origin_node["h"],
    ) == (0, 0, 200, 100)
    for rendered_node in (main_node, origin_node):
        for internal_key in ("x_px", "y_px", "width_px", "height_px"):
            assert internal_key not in rendered_node
    assert snap_payload["document_json"] == original_snap_doc


@pytest.mark.asyncio
async def test_snapshot_compare_preview_preserves_existing_wire_geometry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证快照节点已含含零线形几何键与更新时间时原值被保留且容错畸形项。

    Args: monkeypatch。
    """
    dash_id = uuid.uuid4()
    snap_id = uuid.uuid4()
    empty_snap_id = uuid.uuid4()
    node_id = uuid.uuid4()
    null_wire_node_id = uuid.uuid4()
    sample_png = _encode_png(4, 3, (10, 20, 30, 255))
    captured_payloads: list[dict[str, Any]] = []
    snap_document = {
        "name": "已有线形大屏",
        "design_width": 1920,
        "design_height": 1080,
        "updated_at": "2026-12-01T00:00:00Z",
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "text-card",
                "x": 0,
                "y": 0,
                "w": 180,
                "h": 90,
                "x_px": 999,
                "y_px": 888,
                "width_px": 777,
                "height_px": 666,
                "z_index": 0,
                "is_visible": True,
                "config_json": {},
                "bindings": [],
            },
            {
                "id": str(null_wire_node_id),
                "module_type": "text-card",
                "x": None,
                "x_px": 50,
                "y_px": 60,
                "width_px": 300,
                "height_px": 150,
                "z_index": 1,
                "is_visible": True,
                "config_json": {},
                "bindings": [],
            },
            "non-dict-node",
        ],
    }

    async def _handler(request: httpx.Request) -> httpx.Response:
        """返回测试大屏与两类边界快照响应。Args: request。"""
        await asyncio.sleep(0)
        if request.url.path.endswith(f"/dashboards/{dash_id}"):
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "message": "ok",
                    "data": {
                        "id": str(dash_id),
                        "row_version": 2,
                        "design_width": 1920,
                        "design_height": 1080,
                        "updated_at": "2026-12-02T00:00:00Z",
                        "nodes": [],
                    },
                },
            )
        if request.url.path.endswith(f"/snapshots/{snap_id}"):
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "message": "ok",
                    "data": {
                        "id": str(snap_id),
                        "dashboard_id": str(dash_id),
                        "row_version": 1,
                        "created_at": "2026-12-02T01:00:00Z",
                        "document_json": snap_document,
                    },
                },
            )
        if request.url.path.endswith(f"/snapshots/{empty_snap_id}"):
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "message": "ok",
                    "data": {
                        "id": str(empty_snap_id),
                        "dashboard_id": str(dash_id),
                        "row_version": 1,
                        "document_json": None,
                    },
                },
            )
        return httpx.Response(404, json={"code": 404, "message": "not found"})

    async def _fake_browser(raw: bytes) -> bytes:
        """记录传给浏览器的渲染载荷并返回固定测试图。Args: raw。"""
        captured_payloads.append(json.loads(raw.decode("utf-8")))
        return json.dumps(
            {
                "png": base64.b64encode(sample_png).decode("ascii"),
                "visual": {"visible_nodes": 1, "issues": []},
            }
        ).encode("utf-8")

    monkeypatch.setattr(mcp_preview, "_browser", _fake_browser)
    catalog = Catalog(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_handler), base_url="http://edge.test"
    ) as client:
        tool_context = mcp_tools.ToolContext(
            catalog=catalog,
            client=client,
            preview_slots=asyncio.Semaphore(2),
            modules=load_module_catalog(),
        )
        reply = await mcp_tools.invoke(
            tool_context,
            "dashboard_preview",
            {
                "dashboard_id": str(dash_id),
                "viewport": "1080p",
                "compare_snapshot_id": str(snap_id),
            },
        )
        empty_reply = await mcp_tools.invoke(
            tool_context,
            "dashboard_preview",
            {
                "dashboard_id": str(dash_id),
                "viewport": "1080p",
                "compare_snapshot_id": str(empty_snap_id),
            },
        )

    assert reply["isError"] is False
    assert empty_reply["isError"] is False
    base_doc = cast(dict[str, Any], captured_payloads[1]["document"])
    base_node = cast(dict[str, Any], base_doc["nodes"][0])
    fallback_node = cast(dict[str, Any], base_doc["nodes"][1])
    assert base_doc["updated_at"] == "2026-12-01T00:00:00Z"
    assert (base_node["x"], base_node["y"], base_node["w"], base_node["h"]) == (
        0,
        0,
        180,
        90,
    )
    assert (
        fallback_node["x"],
        fallback_node["y"],
        fallback_node["w"],
        fallback_node["h"],
    ) == (50, 60, 300, 150)
    assert base_doc["nodes"][2] == "non-dict-node"
    for rendered_node in (base_node, fallback_node):
        for internal_key in ("x_px", "y_px", "width_px", "height_px"):
            assert internal_key not in rendered_node
    empty_base_doc = cast(dict[str, Any], captured_payloads[3]["document"])
    assert empty_base_doc == {"id": str(dash_id), "row_version": 1}


def test_twin3d_preview_camera_override_switches_default_and_fallback() -> None:
    """验证 3D 预览相机覆盖切换默认视点并兼容缺省下标标识。"""
    node_id = uuid.uuid4()
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {
                    "twin": {
                        "cameras": [
                            {
                                "id": "cam-1",
                                "name": "主视点",
                                "position": [10, 10, 10],
                                "target": [0, 0, 0],
                                "fov": 45,
                                "isDefault": True,
                            },
                            {
                                "id": "cam-2",
                                "name": "锅炉特写",
                                "position": [3, 4, 5],
                                "target": [0, 0, 0],
                                "fov": 45,
                                "isDefault": False,
                            },
                        ]
                    }
                },
            }
        ],
    }
    overridden = mcp_preview.apply_twin3d_preview_overrides(
        doc,
        mcp_preview.Twin3dPreviewOptions(
            node_id=node_id, camera_id="cam-2", allow_model_assets=True
        ),
    )
    twin_after = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], overridden["nodes"])[0]["config_json"][
            "twin"
        ],
    )
    assert twin_after["cameras"][0]["isDefault"] is False
    assert twin_after["cameras"][1]["isDefault"] is True
    assert "viewpoints" not in twin_after
    orig_cameras = cast(
        list[dict[str, Any]],
        cast(list[dict[str, Any]], doc["nodes"])[0]["config_json"]["twin"][
            "cameras"
        ],
    )
    assert orig_cameras[0]["isDefault"] is True
    assert orig_cameras[1]["isDefault"] is False

    fallback_doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {
                    "twin": {
                        "cameras": [
                            "ignored",
                            {
                                "id": "  ",
                                "name": "二号视角",
                                "isDefault": False,
                            },
                            {"name": "三号视角", "isDefault": True},
                        ]
                    }
                },
            }
        ],
    }
    fallback_out = mcp_preview.apply_twin3d_preview_overrides(
        fallback_doc,
        mcp_preview.Twin3dPreviewOptions(node_id=node_id, camera_id="camera-1"),
    )
    fallback_cameras = cast(
        list[Any],
        cast(list[dict[str, Any]], fallback_out["nodes"])[0]["config_json"][
            "twin"
        ]["cameras"],
    )
    assert fallback_cameras[1]["isDefault"] is True
    assert fallback_cameras[2]["isDefault"] is False


def test_twin3d_preview_camera_override_preserves_defaults_when_unmatched() -> (
    None
):
    """验证 3D 预览指定未知相机标识或缺少相机列表时保留原默认状态。"""
    node_id = uuid.uuid4()
    doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {
                    "twin": {
                        "cameras": [
                            {"id": "cam-1", "isDefault": True},
                            {"id": "cam-2", "isDefault": False},
                        ]
                    }
                },
            }
        ],
    }
    overridden = mcp_preview.apply_twin3d_preview_overrides(
        doc,
        mcp_preview.Twin3dPreviewOptions(node_id=node_id, camera_id="missing"),
    )
    twin_after = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], overridden["nodes"])[0]["config_json"][
            "twin"
        ],
    )
    assert twin_after["cameras"][0]["isDefault"] is True
    assert twin_after["cameras"][1]["isDefault"] is False
    assert "viewpoints" not in twin_after

    blank_out = mcp_preview.apply_twin3d_preview_overrides(
        doc,
        mcp_preview.Twin3dPreviewOptions(node_id=node_id, camera_id="   "),
    )
    blank_twin = cast(
        dict[str, Any],
        cast(list[dict[str, Any]], blank_out["nodes"])[0]["config_json"][
            "twin"
        ],
    )
    assert blank_twin["cameras"][0]["isDefault"] is True
    assert blank_twin["cameras"][1]["isDefault"] is False

    no_cameras_doc: dict[str, Any] = {
        "id": str(uuid.uuid4()),
        "row_version": 1,
        "nodes": [
            {
                "id": str(node_id),
                "module_type": "twin-view",
                "config_json": {"twin": {}},
            }
        ],
    }
    no_cameras_out = mcp_preview.apply_twin3d_preview_overrides(
        no_cameras_doc,
        mcp_preview.Twin3dPreviewOptions(node_id=node_id, camera_id="cam-1"),
    )
    assert (
        cast(list[dict[str, Any]], no_cameras_out["nodes"])[0]["config_json"][
            "twin"
        ]
        == {}
    )

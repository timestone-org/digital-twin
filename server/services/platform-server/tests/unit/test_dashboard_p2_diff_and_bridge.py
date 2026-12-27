"""验证历史快照语义与视觉回归对比（DT-16）及来源标注与受控草稿桥接（DT-17）。"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import struct
import uuid
import zlib
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import Conflict, NotFound, PermissionDenied
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas.p2_runtime import (
    DraftBridgeOpenIn,
    DraftBridgeSyncIn,
    SnapshotCompareIn,
)
from platform_server.apps.dashboard.schemas.snapshot import (
    SnapshotCreateIn,
    SnapshotRestoreIn,
)
from platform_server.apps.dashboard.services import (
    draft_bridge_service,
    load_module_catalog,
    snapshot_compare_service,
    snapshot_service,
)
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.apps.mcp import preview as mcp_preview
from platform_server.apps.mcp import tools as mcp_tools
from platform_server.apps.mcp.catalog import Catalog
from platform_server.apps.mcp.visual_diff import (
    compare_png_images,
    decode_png_pixels,
)
from unit.dashboard_sqlite import dashboard_sqlite_session

SCHEMA_PATH = (
    Path(__file__).resolve().parents[2] / "openapi.json"
)  # 平台接口契约文件路径


class _StubPoints:
    """测试用点位目录桩。"""

    async def known_node_keys(self, node_keys: Iterable[str]) -> set[str]:
        """将全部请求点位键视为存在。Args: node_keys。"""
        return set(node_keys)


class _MemoryCache:
    """实现 CacheLike 最小协议的内存缓存替身，支持 TTL 覆盖与删除。"""

    def __init__(self) -> None:
        """初始化内存键值存储。"""
        self.store: dict[str, Any] = {}

    async def ping(self) -> bool:
        """返回连通状态。"""
        return True

    async def get(self, key: str) -> str | None:
        """读取字符串值。Args: key。"""
        raw = self.store.get(key)
        return str(raw) if raw is not None else None

    async def get_json(self, key: str) -> Any | None:
        """读取 JSON 对象值。Args: key。"""
        return self.store.get(key)

    async def set_json(self, key: str, value: Any, *, ttl_s: int) -> None:
        """写入 JSON 对象值。Args: key, value, ttl_s。"""
        del ttl_s
        self.store[key] = value

    async def set_if_absent(self, key: str, value: str, *, ttl_s: int) -> bool:
        """键不存在时写入。Args: key, value, ttl_s。"""
        del ttl_s
        if key in self.store:
            return False
        self.store[key] = value
        return True

    async def renew_if_owner(
        self,
        key: str,
        value: str,
        *,
        ttl_s: int,
        replacement: str | None = None,
    ) -> bool:
        """属主匹配时续期。Args: key, value, ttl_s, replacement。"""
        del ttl_s
        if self.store.get(key) != value:
            return False
        if replacement is not None:
            self.store[key] = replacement
        return True

    async def delete_if_owner(
        self, key: str, value: str, *, related_key: str | None = None
    ) -> bool:
        """属主匹配时删除。Args: key, value, related_key。"""
        if self.store.get(key) != value:
            return False
        self.store.pop(key, None)
        if related_key is not None:
            self.store.pop(related_key, None)
        return True

    async def delete(self, key: str) -> None:
        """删除指定键。Args: key。"""
        self.store.pop(key, None)

    async def add_to_set(self, key: str, *members: str) -> None:
        """向集合键追加成员。Args: key, members。"""
        self.store.setdefault(key, set()).update(members)

    async def pop_set(self, key: str, *, count: int = 100) -> list[str]:
        """弹出集合键成员。Args: key, count。"""
        del count
        return list(self.store.pop(key, set()))

    async def exists(self, key: str) -> bool:
        """判断键是否存在。Args: key。"""
        return key in self.store

    async def incr_in_window(self, key: str, *, window_s: int) -> int:
        """窗口自增计数。Args: key, window_s。"""
        del window_s
        next_count = int(self.store.get(key, 0)) + 1
        self.store[key] = next_count
        return next_count

    async def close(self) -> None:
        """关闭缓存替身。"""
        return


def _filter_png_byte(
    filter_type: int,
    byte_value: int,
    left: int,
    upper: int,
    upper_left: int,
) -> int:
    """按指定 PNG 滤波模式编码单个字节。

    Args: filter_type, byte_value, left, upper, upper_left。
    """
    if filter_type == 0:
        return byte_value
    if filter_type == 1:
        return (byte_value - left) & 0xFF
    if filter_type == 2:
        return (byte_value - upper) & 0xFF
    if filter_type == 3:
        return (byte_value - ((left + upper) >> 1)) & 0xFF
    est = left + upper - upper_left
    dl, du, dd = abs(est - left), abs(est - upper), abs(est - upper_left)
    pred = (
        left if dl <= du and dl <= dd else (upper if du <= dd else upper_left)
    )
    return (byte_value - pred) & 0xFF


def _build_png(
    width: int,
    height: int,
    rgba: tuple[int, int, int, int],
    *,
    filter_type: int = 0,
    pixel_override: tuple[int, int, tuple[int, int, int, int]] | None = None,
) -> bytes:
    """用标准库构造合法 8-bit RGBA PNG 测试字节流。

    Args: width, height, rgba, filter_type, pixel_override。
    """

    def _chunk(ctype: bytes, data: bytes) -> bytes:
        """封装单个 PNG 数据块与 CRC 校验。Args: ctype, data。"""
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return (
            struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)
        )

    raw_rows: list[bytes] = []
    for row_index in range(height):
        row = bytearray()
        for col_index in range(width):
            color = (
                pixel_override[2]
                if pixel_override
                and pixel_override[0] == col_index
                and pixel_override[1] == row_index
                else rgba
            )
            row.extend(color)
        raw_rows.append(bytes(row))
    filtered = bytearray()
    for row_index, row in enumerate(raw_rows):
        filtered.append(filter_type)
        prev = raw_rows[row_index - 1] if row_index > 0 else bytes(len(row))
        for byte_index, byte_value in enumerate(row):
            left = row[byte_index - 4] if byte_index >= 4 else 0
            upper = prev[byte_index]
            upper_left = prev[byte_index - 4] if byte_index >= 4 else 0
            filtered.append(
                _filter_png_byte(
                    filter_type, byte_value, left, upper, upper_left
                )
            )
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(bytes(filtered)))
        + _chunk(b"IEND", b"")
    )


async def _seed_dashboard(
    session: AsyncSession,
) -> tuple[Dashboard, DashboardNode, DashboardBinding]:
    """创建含节点、绑定与联动规则的基础测试大屏。Args: session。"""
    now = datetime.now(UTC)
    project = DashboardProject(
        id=uuid7(), name="DT16/17 项目", created_at=now, updated_at=now
    )
    session.add(project)
    await session.flush()
    node_id = uuid7()
    dash = Dashboard(
        id=uuid7(),
        project_id=project.id,
        name="初始大屏",
        created_at=now,
        updated_at=now,
        theme_json={"accent": "#22d3ee"},
        chrome_json={
            "interactions": [
                {
                    "id": "r1",
                    "source": {"nodeId": str(node_id), "event": "click"},
                    "action": {"type": "show", "targets": [str(node_id)]},
                }
            ]
        },
    )
    session.add(dash)
    await session.flush()
    node = DashboardNode(
        id=node_id,
        dashboard_id=dash.id,
        client_key="kpi-1",
        module_type="data-card",
        x_px=10,
        y_px=20,
        width_px=200,
        height_px=100,
        config_json={"title": "旧文案", "style": {"color": "#fff"}},
        created_at=now,
        updated_at=now,
    )
    session.add(node)
    await session.flush()
    binding = DashboardBinding(
        id=uuid7(),
        node_id=node.id,
        field_key="cellValues[0].value",
        source_kind="static",
        static_value_json=10,
        created_at=now,
        updated_at=now,
    )
    session.add(binding)
    await session.flush()
    return dash, node, binding


@pytest.mark.asyncio
async def test_snapshot_compare_semantic_diff_and_restore_traceability() -> (
    None
):
    """验证复用 DT-04 快照的语义差异对比与恢复后可追溯新版本（DT-16）。"""
    context = ValidationContext(
        catalog=load_module_catalog(), points=_StubPoints()
    )
    async with dashboard_sqlite_session() as session:
        dash, node, binding = await _seed_dashboard(session)
        snap_v1 = await snapshot_service.create_manual_snapshot(
            session,
            dashboard_id=dash.id,
            payload=SnapshotCreateIn(label="基线 v1"),
            caller_id=uuid7(),
        )
        same = await snapshot_compare_service.compare_snapshots(
            session,
            dashboard_id=dash.id,
            payload=SnapshotCompareIn(base_snapshot_id=snap_v1.id),
        )
        assert same.is_identical is True
        assert same.change_scopes == []
        assert same.is_base_restorable is True
        assert same.is_target_restorable is True

        dash.name = "升级大屏"
        dash.theme_json = {"accent": "#f97316"}
        dash.chrome_json = {
            "interactions": [
                {
                    "id": "r1",
                    "source": {"nodeId": str(node.id), "event": "click"},
                    "action": {"type": "hide", "targets": [str(node.id)]},
                },
                {
                    "id": "r2",
                    "source": {"nodeId": str(node.id), "event": "click"},
                    "action": {"type": "closeModal"},
                },
            ]
        }
        dash.row_version = 2
        node.x_px = 80
        node.config_json = {"title": "新文案", "style": {"color": "#000"}}
        binding.static_value_json = 20
        added_node = DashboardNode(
            id=uuid7(),
            dashboard_id=dash.id,
            client_key="kpi-2",
            module_type="data-card",
            x_px=300,
            y_px=20,
            width_px=200,
            height_px=100,
            config_json={},
            created_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
        )
        session.add(added_node)
        await session.flush()

        diff = await snapshot_compare_service.compare_snapshots(
            session,
            dashboard_id=dash.id,
            payload=SnapshotCompareIn(base_snapshot_id=snap_v1.id),
        )
        assert diff.is_identical is False
        assert set(diff.change_scopes) == {
            "metadata",
            "theme",
            "chrome",
            "layout",
            "config",
            "bindings",
            "interactions",
        }
        assert "name" in diff.metadata_changed_fields
        assert "accent" in diff.theme_changed_keys
        assert any(
            d.node_id == str(node.id)
            and "style.color" in d.changed_config_paths
            for d in diff.node_diffs
        )
        assert any(
            d.node_id == str(added_node.id) and d.change_kind == "added"
            for d in diff.node_diffs
        )
        assert any(
            b.field_key == "cellValues[0].value" and b.change_kind == "modified"
            for b in diff.binding_diffs
        )
        assert {i.rule_id: i.change_kind for i in diff.interaction_diffs} == {
            "r1": "modified",
            "r2": "added",
        }

        restored = await snapshot_service.restore_snapshot(
            session,
            dashboard_id=dash.id,
            snapshot_id=snap_v1.id,
            payload=SnapshotRestoreIn(expected_version=2),
            context=context,
            caller_id=uuid7(),
        )
        assert restored.saved_version == 3
        after_restore = await snapshot_compare_service.compare_snapshots(
            session,
            dashboard_id=dash.id,
            payload=SnapshotCompareIn(base_snapshot_id=snap_v1.id),
        )
        assert after_restore.is_identical is True

        with pytest.raises(NotFound):
            await snapshot_compare_service.compare_snapshots(
                session,
                dashboard_id=dash.id,
                payload=SnapshotCompareIn(base_snapshot_id=uuid7()),
            )


def test_png_visual_diff_filters_and_mismatch() -> None:
    """验证纯标准库 PNG 反滤波解码与像素差异统计（DT-16）。"""
    for ftype in range(5):
        base_png = _build_png(4, 3, (10, 20, 30, 255), filter_type=ftype)
        decoded = decode_png_pixels(base_png)
        assert decoded is not None
        assert decoded[:3] == (4, 3, 4)
        same = compare_png_images(base_png, base_png)
        assert same.is_identical is True
        assert same.diff_pixels == 0
    changed_png = _build_png(
        4, 3, (10, 20, 30, 255), pixel_override=(1, 1, (200, 20, 30, 255))
    )
    diff = compare_png_images(_build_png(4, 3, (10, 20, 30, 255)), changed_png)
    assert diff.is_identical is False
    assert diff.diff_pixels == 1
    assert diff.total_pixels == 12
    mismatch = compare_png_images(
        _build_png(4, 3, (10, 20, 30, 255)),
        _build_png(2, 2, (10, 20, 30, 255)),
    )
    assert mismatch.is_dimension_mismatch is True
    invalid = compare_png_images(b"not-a-png", b"other")
    assert invalid.is_identical is False
    jpeg_buffer = io.BytesIO()
    Image.new("RGB", (4, 3), color=(10, 20, 30)).save(
        jpeg_buffer, format="JPEG"
    )
    assert decode_png_pixels(jpeg_buffer.getvalue()) is None
    assert decode_png_pixels(b"\x89PNG\r\n\x1a\ncorrupt") is None
    assert compare_png_images(b"bad", b"bad").is_identical is True
    palette_buffer = io.BytesIO()
    Image.new("P", (4, 3)).save(palette_buffer, format="PNG")
    palette_dec = decode_png_pixels(palette_buffer.getvalue())
    assert palette_dec is not None
    assert palette_dec[:3] == (4, 3, 4)
    within_tol = _build_png(
        4, 3, (10, 20, 30, 255), pixel_override=(0, 0, (12, 20, 30, 255))
    )
    tol_diff = compare_png_images(
        _build_png(4, 3, (10, 20, 30, 255)), within_tol, channel_tolerance=2
    )
    assert tol_diff.diff_pixels == 0
    assert tol_diff.is_identical is True
    filter_zero = _build_png(4, 3, (10, 20, 30, 255), filter_type=0)
    filter_one = _build_png(4, 3, (10, 20, 30, 255), filter_type=1)
    assert compare_png_images(filter_zero, filter_one).is_identical is True
    ihdr_data = struct.pack(">IIBBBBB", 4, 3, 8, 6, 0, 0, 0)
    partial_idat = zlib.compress(b"\x00" + b"\x00" * 16)[:6]

    def _raw_chunk(chunk_type: bytes, data: bytes) -> bytes:
        """封装单个 PNG 块用于畸形流解码回归测试。Args: chunk_type, data。"""
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return (
            struct.pack(">I", len(data))
            + chunk_type
            + data
            + struct.pack(">I", crc)
        )

    malformed_multi_idat = (
        b"\x89PNG\r\n\x1a\n"
        + _raw_chunk(b"IHDR", ihdr_data)
        + _raw_chunk(b"IDAT", partial_idat)
        + _raw_chunk(b"!!!!", b"bad")
    )
    assert decode_png_pixels(malformed_multi_idat) is None


@pytest.mark.asyncio
async def test_draft_bridge_lifecycle_tab_conflict_and_no_autosave() -> None:
    """验证 ADR-0023 受控草稿桥接授权、切标签拒绝、并发冲突与撤销（DT-17）。"""
    cache = _MemoryCache()
    owner_id = uuid7()
    other_user = uuid7()
    async with dashboard_sqlite_session() as session:
        dash, _, _ = await _seed_dashboard(session)
        opened = await draft_bridge_service.open_draft_bridge(
            session,
            cache,
            dashboard_id=dash.id,
            payload=DraftBridgeOpenIn(
                tab_id="tab-alpha",
                base_version=1,
                ttl_seconds=120,
                scope="read_only",
                selected_node_ids=["n1"],
                is_dirty=True,
                undo_depth=3,
                redo_depth=1,
                draft_document={"nodes": [{"id": "n1", "x_px": 99}]},
            ),
            caller_id=owner_id,
        )
        assert opened.document_source == "browser_draft_bridge"
        assert opened.has_concurrent_save_conflict is False
        assert dash.row_version == 1

        synced = await draft_bridge_service.sync_draft_bridge(
            session,
            cache,
            dashboard_id=dash.id,
            bridge_id=opened.bridge_id,
            payload=DraftBridgeSyncIn(
                tab_id="tab-alpha",
                base_version=1,
                is_dirty=True,
                undo_depth=2,
                redo_depth=2,
                draft_document={"nodes": [{"id": "n1", "x_px": 50}]},
            ),
            caller_id=owner_id,
        )
        assert synced.revision == 2
        assert synced.undo_depth == 2
        assert synced.redo_depth == 2

        with pytest.raises(Conflict):
            await draft_bridge_service.sync_draft_bridge(
                session,
                cache,
                dashboard_id=dash.id,
                bridge_id=opened.bridge_id,
                payload=DraftBridgeSyncIn(tab_id="tab-other", base_version=1),
                caller_id=owner_id,
            )

        with pytest.raises(PermissionDenied):
            await draft_bridge_service.read_draft_bridge(
                session,
                cache,
                dashboard_id=dash.id,
                bridge_id=opened.bridge_id,
                caller_id=other_user,
            )

        dash.row_version = 2
        await session.flush()
        conflict_read = await draft_bridge_service.read_draft_bridge(
            session,
            cache,
            dashboard_id=dash.id,
            bridge_id=opened.bridge_id,
            caller_id=owner_id,
            expected_tab_id="tab-alpha",
        )
        assert conflict_read.has_concurrent_save_conflict is True
        assert conflict_read.saved_version == 2
        assert conflict_read.base_version == 1

        with pytest.raises(Conflict):
            await draft_bridge_service.read_draft_bridge(
                session,
                cache,
                dashboard_id=dash.id,
                bridge_id=opened.bridge_id,
                caller_id=owner_id,
                expected_tab_id="tab-switched",
            )

        revoked = await draft_bridge_service.revoke_draft_bridge(
            session,
            cache,
            dashboard_id=dash.id,
            bridge_id=opened.bridge_id,
            caller_id=owner_id,
        )
        assert revoked.is_revoked is True
        with pytest.raises(NotFound):
            await draft_bridge_service.read_draft_bridge(
                session,
                cache,
                dashboard_id=dash.id,
                bridge_id=opened.bridge_id,
                caller_id=owner_id,
            )


@pytest.mark.asyncio
async def test_mcp_source_annotations_and_snapshot_visual_compare(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 MCP 响应来源与基础版本标注及多视口快照视觉回归对比（DT-16/17）。"""
    catalog = Catalog(json.loads(SCHEMA_PATH.read_text(encoding="utf-8")))
    dash_id = uuid.uuid4()
    snap_id = uuid.uuid4()
    node_id = uuid.uuid4()
    base_png = _build_png(4, 3, (10, 20, 30, 255))
    target_png = _build_png(
        4, 3, (10, 20, 30, 255), pixel_override=(0, 0, (250, 20, 30, 255))
    )

    def _handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith(f"/dashboards/{dash_id}"):
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "message": "ok",
                    "data": {
                        "id": str(dash_id),
                        "row_version": 3,
                        "design_width": 1920,
                        "design_height": 1080,
                        "nodes": [
                            {
                                "id": str(node_id),
                                "module_type": "text-card",
                                "x_px": 0,
                                "y_px": 0,
                                "width_px": 100,
                                "height_px": 50,
                                "config_json": {},
                                "bindings": [],
                            }
                        ],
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
                        "document_json": {
                            "design_width": 1920,
                            "design_height": 1080,
                            "nodes": [],
                        },
                    },
                },
            )
        if "/draft-bridge/" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "message": "ok",
                    "data": {
                        "bridge_id": str(snap_id),
                        "base_version": 1,
                        "saved_version": 3,
                        "has_concurrent_save_conflict": True,
                    },
                },
            )
        if request.url.path.endswith("/node-outlines"):
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "message": "ok",
                    "data": {
                        "id": str(dash_id),
                        "row_version": 3,
                        "design_width": 1920,
                        "design_height": 1080,
                        "nodes": [],
                    },
                },
            )
        return httpx.Response(404, json={"code": 404, "message": "not found"})

    render_payloads: list[dict[str, Any]] = []

    async def _fake_browser(raw: bytes) -> bytes:
        parsed = json.loads(raw.decode("utf-8"))
        render_payloads.append(parsed)
        is_base = parsed["document"].get("row_version") == 1
        png = base_png if is_base else target_png
        return json.dumps(
            {
                "png": base64.b64encode(png).decode("ascii"),
                "visual": {"visible_nodes": 1, "issues": []},
                "interactions": [
                    {
                        "step_index": 0,
                        "action": "press_escape",
                        "status": "ok",
                        "modal_visible": False,
                        "is_restored_to_initial": True,
                    }
                ],
            }
        ).encode("utf-8")

    monkeypatch.setattr(mcp_preview, "_browser", _fake_browser)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_handler), base_url="http://edge.test"
    ) as client:
        tool_ctx = mcp_tools.ToolContext(
            catalog=catalog,
            client=client,
            preview_slots=asyncio.Semaphore(2),
            modules=load_module_catalog(),
        )
        read_res = await mcp_tools.invoke(
            tool_ctx,
            "platform_read",
            {
                "operation": "design.read_dashboard",
                "path": {"dashboard_id": str(dash_id)},
            },
        )
        assert read_res["structuredContent"] == {
            "document_source": "saved_document",
            "base_version": 3,
        }
        bridge_res = await mcp_tools.invoke(
            tool_ctx,
            "platform_read",
            {
                "operation": "design.read_draft_bridge",
                "path": {
                    "dashboard_id": str(dash_id),
                    "bridge_id": str(snap_id),
                },
            },
        )
        assert bridge_res["structuredContent"] == {
            "document_source": "browser_draft_bridge",
            "base_version": 1,
            "saved_version": 3,
            "has_concurrent_save_conflict": True,
        }
        outline_res = await mcp_tools.invoke(
            tool_ctx,
            "platform_read",
            {
                "operation": "design.read_dashboard",
                "path": {"dashboard_id": str(dash_id)},
                "view": "outline",
            },
        )
        assert outline_res["structuredContent"] == {
            "document_source": "saved_document",
            "base_version": 3,
        }
        prev_res = await mcp_tools.invoke(
            tool_ctx,
            "dashboard_preview",
            {
                "dashboard_id": str(dash_id),
                "viewport": "1080p",
                "fixed_clock_iso": "2026-12-22T00:00:00Z",
                "compare_snapshot_id": str(snap_id),
                "compare_viewports": ["720p", "1080p", "4k"],
                "interactions": [{"action": "press_escape"}],
                "twin3d": {
                    "camera_id": "cam-1",
                    "allow_model_assets": True,
                },
            },
        )
        assert prev_res["isError"] is False
        structured = prev_res["structuredContent"]
        assert isinstance(structured, dict)
        assert structured["document_source"] == "saved_document"
        assert structured["base_version"] == 3
        regression = structured["visual_regression"]
        assert isinstance(regression, dict)
        assert len(regression["comparisons"]) == 3
        assert regression["comparisons"][0]["diff_pixels"] == 1
        assert all(
            p.get("fixedClockIso") == "2026-12-22T00:00:00Z"
            for p in render_payloads
        )

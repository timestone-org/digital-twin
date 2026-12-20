"""校验节点出参模型经过 JSON 序列化往返后的字段别名与反序列化契约。"""

import uuid
from datetime import UTC, datetime

from platform_server.apps.dashboard.schemas import NodeOut

GEOMETRY_ALIASES = ("x", "y", "w", "h")  # 节点几何短别名


def _node() -> NodeOut:
    """构造测试用节点出参对象。"""
    now = datetime.now(UTC)
    return NodeOut(
        id=uuid.uuid4(),
        dashboard_id=uuid.uuid4(),
        parent_id=None,
        client_key=None,
        module_type="text-block",
        x_px=10,
        y_px=20,
        width_px=400,
        height_px=300,
        z_index=0,
        is_visible=True,
        config_json={},
        created_at=now,
        updated_at=now,
    )


def test_geometry_serializes_under_the_short_names() -> None:
    """验证节点几何字段序列化时输出短别名。"""
    dumped = NodeOut.model_dump(_node(), mode="json", by_alias=True)

    assert all(alias in dumped for alias in GEOMETRY_ALIASES)


def test_a_node_survives_the_idempotency_cache_round_trip() -> None:
    """验证节点出参经 JSON 别名序列化后可正确反序列化还原。"""
    original = _node()

    restored = NodeOut.model_validate(
        original.model_dump(mode="json", by_alias=True)
    )

    assert (
        restored.x_px,
        restored.y_px,
        restored.width_px,
        restored.height_px,
    ) == (10, 20, 400, 300)


def test_construction_by_field_name_still_works() -> None:
    """验证节点出参模型仍支持按 Python 字段名构造。"""
    assert _node().width_px == 400

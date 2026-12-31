"""校验大屏公开分享的令牌生成与校验、字段脱敏与联动规则转换契约。"""

import json
import uuid
from datetime import UTC, datetime
from typing import Any

from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.services import (
    public_interactions,
    share_service,
)

# 测试大屏 ID
DASHBOARD_ID = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c1")
# 跳转目标大屏 ID
TARGET_ID = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c2")
# 测试项目 ID
PROJECT_ID = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c2")
# 测试节点 ID
NODE_ID = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c3")
# 测试绑定 ID
BINDING_ID = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c4")
MOMENT = datetime(2026, 8, 14, 9, 30, tzinfo=UTC)  # 固定测试时间戳
TOKEN_CHARS = 43  # 公开令牌字符长度

PUBLIC_DASHBOARD_KEYS = frozenset(  # 公开大屏出参允许的字段集合
    {
        "name",
        "description",
        "design_width",
        "design_height",
        "schema_version",
        "theme_json",
        "chrome_json",
        "updated_at",
        "nodes",
    }
)
PUBLIC_NODE_KEYS = frozenset(  # 公开节点出参允许的字段集合
    {
        "id",
        "parent_id",
        "client_key",
        "module_type",
        "x",
        "y",
        "w",
        "h",
        "z_index",
        "is_visible",
        "config_json",
        "bindings",
    }
)
PUBLIC_BINDING_KEYS = frozenset(  # 公开绑定出参允许的字段集合
    {
        "id",
        "field_key",
        "source_kind",
        "node_key",
        "static_value_json",
        "compute_json",
        "detail_json",
        "transform_json",
    }
)


def make_dashboard() -> Dashboard:
    """构造测试用大屏对象。"""
    return Dashboard(
        id=DASHBOARD_ID,
        project_id=PROJECT_ID,
        name="光伏总览",
        description="厂区总览",
        design_width=1920,
        design_height=1080,
        theme_json={"mode": "dark"},
        chrome_json={"header": True},
        row_version=7,
        schema_version=1,
        is_public=True,
        public_token="tok",
        created_at=MOMENT,
        updated_at=MOMENT,
    )


def make_node() -> DashboardNode:
    """构造测试用画布节点对象。"""
    return DashboardNode(
        id=NODE_ID,
        dashboard_id=DASHBOARD_ID,
        parent_id=None,
        client_key="header-1",
        module_type="header",
        x_px=0,
        y_px=0,
        width_px=1920,
        height_px=96,
        z_index=3,
        is_visible=True,
        config_json={"title": "厂区"},
        created_at=MOMENT,
        updated_at=MOMENT,
    )


def make_binding() -> DashboardBinding:
    """构造测试用绑定对象。"""
    return DashboardBinding(
        id=BINDING_ID,
        node_id=NODE_ID,
        field_key="value",
        source_kind="static",
        node_key=None,
        static_value_json=42,
        compute_json=None,
        detail_json=None,
        transform_json=None,
        created_at=MOMENT,
        updated_at=MOMENT,
    )


def dumped(model: Any) -> dict[str, Any]:
    """按对外别名序列化出参模型。

    Args: model。
    """
    payload: dict[str, Any] = model.model_dump(mode="json", by_alias=True)
    return payload


def test_every_publish_mints_a_brand_new_token() -> None:
    """验证每次生成的公开令牌均不重复。"""
    minted = {share_service.new_public_token() for _ in range(64)}
    assert len(minted) == 64


def test_the_token_is_url_safe_and_long_enough_to_be_unguessable() -> None:
    """验证公开令牌满足长度和 URL 安全字符集要求。"""
    token = share_service.new_public_token()
    assert len(token) == TOKEN_CHARS
    assert set(token) <= set(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    )


def test_a_blank_or_oversized_token_never_reaches_the_database() -> None:
    """验证空串和超长令牌会被格式校验拒绝。"""
    assert not share_service.is_wellformed_token("")
    assert not share_service.is_wellformed_token(
        "x" * (share_service.MAX_TOKEN_CHARS + 1)
    )
    assert share_service.is_wellformed_token(share_service.new_public_token())


def test_the_public_dashboard_carries_only_the_render_fields() -> None:
    """验证公开大屏出参仅包含渲染所需字段。"""
    payload = dumped(
        share_service.to_public_dashboard_out(make_dashboard(), nodes=[])
    )
    assert set(payload) == PUBLIC_DASHBOARD_KEYS


def test_the_public_dashboard_hides_its_place_in_the_library() -> None:
    """验证公开大屏出参不包含内部标识、创建时间和版本号。"""
    payload = dumped(
        share_service.to_public_dashboard_out(make_dashboard(), nodes=[])
    )
    assert "id" not in payload
    assert "project_id" not in payload
    assert "created_at" not in payload
    assert "row_version" not in payload


def test_the_public_dashboard_never_echoes_the_token_back() -> None:
    """验证公开大屏出参不回传令牌和发布状态字段。"""
    payload = dumped(
        share_service.to_public_dashboard_out(make_dashboard(), nodes=[])
    )
    assert "public_token" not in payload
    assert "is_public" not in payload


def test_the_public_chrome_rewrites_a_jump_into_the_targets_token() -> None:
    """验证公开外观配置会将跳转目标大屏 ID 改写为对应公开令牌。"""
    dashboard = make_dashboard()
    dashboard.chrome_json = {
        "card": {"radius": 8},
        "interactions": [
            {
                "id": "r-1",
                "source": {"nodeId": "n-1", "event": "click"},
                "action": {"type": "navigate", "target": str(TARGET_ID)},
            }
        ],
    }

    payload = dumped(
        share_service.to_public_dashboard_out(
            dashboard, nodes=[], tokens={TARGET_ID: "tok-target"}
        )
    )

    rules = payload["chrome_json"]["interactions"]
    assert rules[0]["action"] == {"type": "navigate", "target": "tok-target"}
    assert str(TARGET_ID) not in json.dumps(payload)


def test_a_jump_to_an_unpublished_screen_takes_the_whole_rule_away() -> None:
    """验证指向未发布大屏的跳转规则会被整体移除。"""
    dashboard = make_dashboard()
    dashboard.chrome_json = {
        "interactions": [
            {
                "id": "r-1",
                "source": {"nodeId": "n-1", "event": "click"},
                "action": {"type": "navigate", "target": str(TARGET_ID)},
            }
        ]
    }

    payload = dumped(
        share_service.to_public_dashboard_out(dashboard, nodes=[], tokens={})
    )

    assert payload["chrome_json"] == {}


def test_the_interaction_chrome_key_matches_the_frontend_one() -> None:
    """验证联动规则配置键名与约定的字面量一致。"""
    assert public_interactions.INTERACTIONS_CHROME_KEY == "interactions"


def test_the_public_chrome_keeps_everything_else_verbatim() -> None:
    """验证公开外观配置保留除联动规则外的其他字段。"""
    dashboard = make_dashboard()
    dashboard.chrome_json = {"card": {"radius": 8}, "editor": {"grid": 8}}

    payload = dumped(share_service.to_public_dashboard_out(dashboard, nodes=[]))

    assert payload["chrome_json"] == {
        "card": {"radius": 8},
        "editor": {"grid": 8},
    }


def test_the_public_node_keeps_the_geometry_aliases() -> None:
    """验证公开节点出参包含预期字段集合及几何短别名。"""
    payload = dumped(share_service.to_public_node_out(make_node(), bindings=[]))
    assert set(payload) == PUBLIC_NODE_KEYS
    assert (payload["x"], payload["y"], payload["w"], payload["h"]) == (
        0,
        0,
        1920,
        96,
    )


def test_the_public_node_drops_its_owning_dashboard_and_timestamps() -> None:
    """验证公开节点出参不包含所属大屏 ID 和时间戳。"""
    payload = dumped(share_service.to_public_node_out(make_node(), bindings=[]))
    assert "dashboard_id" not in payload
    assert "created_at" not in payload
    assert "updated_at" not in payload


def test_the_public_binding_drops_its_owning_node_and_timestamps() -> None:
    """验证公开绑定出参仅包含预期字段。"""
    payload = dumped(share_service.to_public_binding_out(make_binding()))
    assert set(payload) == PUBLIC_BINDING_KEYS


def test_bindings_ride_along_under_their_node() -> None:
    """验证公开节点出参中携带其关联的绑定列表。"""
    node = dumped(
        share_service.to_public_node_out(make_node(), bindings=[make_binding()])
    )
    assert [item["field_key"] for item in node["bindings"]] == ["value"]


def test_the_share_state_reports_the_freshly_minted_token() -> None:
    """验证分享状态出参正确返回大屏发布状态与令牌。"""
    payload = dumped(share_service.to_share_out(make_dashboard()))
    assert payload == {
        "dashboard_id": str(DASHBOARD_ID),
        "is_public": True,
        "public_token": "tok",
        "updated_at": "2026-08-14T09:30:00.000Z",
    }


def test_the_share_state_of_a_withdrawn_dashboard_has_no_token() -> None:
    """验证撤回发布后的分享状态出参不包含令牌。"""
    dashboard = make_dashboard()
    dashboard.is_public = False
    dashboard.public_token = None
    payload = dumped(share_service.to_share_out(dashboard))
    assert (payload["is_public"], payload["public_token"]) == (False, None)

"""OPC UA 推送参数服务纯逻辑：版本单调应用与签名用户名守卫。"""

import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from lib.auth import CallerContext
from lib.errors import ValidationFailed
from opcua_server.apps.instance.schemas.publish_params import PublishPatch
from opcua_server.apps.instance.services import publish_params
from opcua_server.apps.instance.services.value_publisher import ValuePublisher


def test_value_publisher_configure_ignores_stale_revision() -> None:
    """验证推送参数配置忽略旧版本修订。"""
    publisher = ValuePublisher(
        realtime=AsyncMock(), window_ms=500, max_items=100
    )
    publisher.configure(2, 1200, 250)
    assert publisher._window_s == 1.2
    assert publisher._max_items == 250

    publisher.configure(1, 300, 50)
    assert publisher._window_s == 1.2
    assert publisher._max_items == 250


def test_merge_preserves_verified_username_and_guards_v1_uuid() -> None:
    """验证参数合并保留已验证用户名、恢复默认值时移除覆盖并拒绝未知键。"""
    fake_container = SimpleNamespace(
        settings=SimpleNamespace(publish_window_ms=500, publish_max_nodes=100)
    )
    uid = uuid.uuid4()
    v2 = CallerContext(
        user_id=uid, username="ops_alice", role="admin", permissions=frozenset()
    )
    v1 = CallerContext(
        user_id=uid, username=str(uid), role="admin", permissions=frozenset()
    )

    after_v2 = publish_params._merge(
        fake_container,  # pyright: ignore[reportArgumentType]
        {},
        v2,
        PublishPatch(values={"publish_window_ms": 900}),
    )
    assert after_v2["publish_window_ms"].username == "ops_alice"
    assert after_v2["publish_window_ms"].previous == 500

    after_v1 = publish_params._merge(
        fake_container,  # pyright: ignore[reportArgumentType]
        after_v2,
        v1,
        PublishPatch(values={"publish_max_nodes": 200}),
    )
    assert after_v1["publish_window_ms"] == after_v2["publish_window_ms"]
    assert after_v1["publish_max_nodes"].username is None

    cleared = publish_params._merge(
        fake_container,  # pyright: ignore[reportArgumentType]
        after_v1,
        v2,
        PublishPatch(values={"publish_window_ms": 500}),
    )
    assert "publish_window_ms" not in cleared
    assert "publish_max_nodes" in cleared

    with pytest.raises(ValidationFailed) as error:
        publish_params._merge(
            fake_container,  # pyright: ignore[reportArgumentType]
            {},
            v2,
            PublishPatch(values={"unknown_key": 10}),
        )
    assert error.value.details[0].field == "values.unknown_key"

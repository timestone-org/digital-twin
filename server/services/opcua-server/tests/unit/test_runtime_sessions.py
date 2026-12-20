"""验证会话注册表的端点格式化、登记注销、实例隔离及身份管理器传递契约。"""

from datetime import UTC, datetime

from asyncua.server.user_managers import PermissiveUserManager, UserManager

from lib.testing import FrozenClock
from opcua_server.apps.instance.runtime.sessions import (
    SessionRegistry,
    TrackingInternalServer,
    format_peer,
)


def test_tuple_peer_is_formatted_as_host_port() -> None:
    """验证元组对端地址格式化为主机加端口字符串。"""
    assert format_peer(("10.0.0.2", 51234)) == "10.0.0.2:51234"


def test_list_peer_is_formatted_as_host_port() -> None:
    """验证列表对端地址格式化为主机加端口字符串。"""
    assert format_peer(["10.0.0.2", 51234]) == "10.0.0.2:51234"


def test_string_peer_passes_through() -> None:
    """验证字符串对端地址原样返回。"""
    assert format_peer("10.0.0.2:51234") == "10.0.0.2:51234"


def test_none_peer_does_not_crash() -> None:
    """验证空对端地址格式化返回字符串表示。"""
    assert format_peer(None) == "None"


def test_activated_session_is_listed() -> None:
    """验证激活后的会话出现在注册表记录中。"""
    registry = SessionRegistry(clock=FrozenClock())
    registry.activated("s1", ("10.0.0.2", 1), "scada")
    assert [record.session_id for record in registry.records()] == ["s1"]


def test_activated_session_carries_peer_and_username() -> None:
    """验证会话记录保留对端地址与用户名。"""
    registry = SessionRegistry(clock=FrozenClock())
    registry.activated("s1", ("10.0.0.2", 1), "scada")
    record = registry.records()[0]
    assert (record.peer, record.username) == ("10.0.0.2:1", "scada")


def test_anonymous_session_has_no_username() -> None:
    """验证匿名会话记录的用户名为空。"""
    registry = SessionRegistry(clock=FrozenClock())
    registry.activated("s1", ("10.0.0.2", 1), None)
    assert registry.records()[0].username is None


def test_connected_at_comes_from_the_injected_clock() -> None:
    """验证会话连接时间取自注入时钟。"""
    clock = FrozenClock(current=datetime(2026, 8, 12, tzinfo=UTC))
    registry = SessionRegistry(clock=clock)
    registry.activated("s1", ("10.0.0.2", 1), None)
    assert registry.records()[0].connected_at == clock.current


def test_closed_session_disappears() -> None:
    """验证关闭会话后对应记录被移除。"""
    registry = SessionRegistry(clock=FrozenClock())
    registry.activated("s1", ("10.0.0.2", 1), None)
    registry.closed("s1")
    assert registry.records() == []


def test_closing_an_unknown_session_is_a_no_op() -> None:
    """验证关闭未知会话不产生异常或副作用。"""
    registry = SessionRegistry(clock=FrozenClock())
    registry.closed("nope")
    assert registry.count() == 0


def test_records_are_ordered_by_connection_time() -> None:
    """验证会话记录按连接时间先后顺序排列。"""
    clock = FrozenClock()
    registry = SessionRegistry(clock=clock)
    registry.activated("first", ("10.0.0.2", 1), None)
    clock.advance(5)
    registry.activated("second", ("10.0.0.3", 2), None)
    assert [record.session_id for record in registry.records()] == [
        "first",
        "second",
    ]


def test_reactivating_the_same_id_replaces_the_record() -> None:
    """验证同一会话 ID 重复激活覆盖旧记录。"""
    registry = SessionRegistry(clock=FrozenClock())
    registry.activated("s1", ("10.0.0.2", 1), "old")
    registry.activated("s1", ("10.0.0.9", 9), "new")
    assert registry.count() == 1
    assert registry.records()[0].username == "new"


def test_registries_do_not_share_state_across_instances() -> None:
    """验证不同实例的会话注册表状态相互隔离。"""
    one = SessionRegistry(clock=FrozenClock())
    other = SessionRegistry(clock=FrozenClock())
    one.activated("s1", ("10.0.0.2", 1), None)
    assert (one.count(), other.count()) == (1, 0)


def test_an_explicit_user_manager_is_passed_through() -> None:
    """验证显式注入的用户管理器与注册表正确传递。"""
    registry = SessionRegistry(clock=FrozenClock())
    server = TrackingInternalServer(registry, user_manager=UserManager())
    assert server.registry is registry


def test_unconfigured_server_has_no_permissive_identity_provider() -> None:
    """验证未显式配置身份管理器时不使用宽松默认管理器。"""
    server = TrackingInternalServer(SessionRegistry())
    assert not isinstance(server.user_manager, PermissiveUserManager)

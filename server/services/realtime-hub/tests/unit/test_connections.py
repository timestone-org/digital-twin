"""验证连接注册表的绑定、清理、匿名配额与移除监听契约。"""

import inspect
import json
import uuid
from datetime import timedelta

from realtime_hub.apps.channel.services import (
    AnonymousQuota,
    Connection,
    ConnectionRegistry,
    GrantedTopic,
)

from lib.utils.timeutils import utcnow


def _connection() -> tuple[Connection, list[dict[str, object]]]:
    """创建登录态测试连接及其消息记录列表。"""
    sent: list[dict[str, object]] = []

    async def send(message: dict[str, object]) -> None:
        """记录发送的字典消息。Args: message。"""
        sent.append(message)

    async def send_frame(frame: str) -> None:
        """解析并记录发送的文本帧。Args: frame。"""
        sent.append(json.loads(frame))

    now = utcnow()
    return (
        Connection(
            id=uuid.uuid4(),
            user_id=uuid.uuid4(),
            codes=frozenset({"opcua:view"}),
            expires_at=now + timedelta(minutes=15),
            send=send,
            send_frame=send_frame,
        ),
        sent,
    )


async def test_a_bound_connection_is_found_by_its_topic() -> None:
    """验证绑定主题后可通过主题查询到该连接。"""
    registry = ConnectionRegistry()
    connection, _sent = _connection()
    registry.add(connection)
    registry.bind(connection.id, "opcua:1")
    assert registry.subscribers("opcua:1") == (connection,)


async def test_binding_twice_is_idempotent() -> None:
    """验证重复绑定同一连接与主题保持幂等。"""
    registry = ConnectionRegistry()
    connection, _sent = _connection()
    registry.add(connection)
    registry.bind(connection.id, "opcua:1")
    registry.bind(connection.id, "opcua:1")
    assert len(registry.subscribers("opcua:1")) == 1


async def test_removing_a_connection_clears_it_from_every_topic() -> None:
    """验证移除连接会清除其在所有主题下的订阅索引。"""
    registry = ConnectionRegistry()
    connection, _sent = _connection()
    registry.add(connection)
    registry.bind(connection.id, "opcua:1")
    registry.bind(connection.id, "opcua:2")
    registry.remove(connection.id)
    assert registry.subscribers("opcua:1") == ()
    assert registry.subscribers("opcua:2") == ()


async def test_the_topic_index_does_not_keep_empty_buckets() -> None:
    """验证移除最后订阅者后不保留空主题索引桶。"""
    registry = ConnectionRegistry()
    connection, _sent = _connection()
    registry.add(connection)
    registry.bind(connection.id, "opcua:1")
    registry.remove(connection.id)
    assert registry._by_topic == {}


async def test_unbinding_the_last_holder_drops_the_topic() -> None:
    """验证解绑最后持有者后删除主题索引键。"""
    registry = ConnectionRegistry()
    connection, _sent = _connection()
    registry.add(connection)
    registry.bind(connection.id, "opcua:1")
    registry.unbind(connection.id, "opcua:1")
    assert registry._by_topic == {}


async def test_binding_an_unknown_connection_does_nothing() -> None:
    """验证绑定不存在的连接不会创建主题索引项。"""
    registry = ConnectionRegistry()
    registry.bind(uuid.uuid4(), "opcua:1")
    assert registry._by_topic == {}


def _anonymous(ticket_hash: str) -> Connection:
    """创建绑定指定票据指纹的匿名测试连接。Args: ticket_hash。"""

    async def send(_message: dict[str, object]) -> None:
        """忽略字典消息发送。Args: _message。"""
        return None  # noqa: RET501

    async def send_frame(_frame: str) -> None:
        """忽略文本帧发送。Args: _frame。"""
        return None  # noqa: RET501

    now = utcnow()
    return Connection(
        id=uuid.uuid4(),
        user_id=None,
        codes=frozenset(),
        expires_at=now + timedelta(minutes=15),
        send=send,
        send_frame=send_frame,
        grant=GrantedTopic(
            ticket_hash=ticket_hash,
            alias=f"public:{ticket_hash}",
            topic="dashboard:d1",
        ),
    )


async def test_one_ticket_cannot_take_more_than_its_share() -> None:
    """验证单票据匿名连接数受配额上限约束且不影响其他票据。"""
    registry = ConnectionRegistry()
    quota = AnonymousQuota(max_total=9, max_per_ticket=2)
    for _ in range(2):
        assert registry.add(_anonymous("aa"), quota=quota)

    assert not registry.add(_anonymous("aa"), quota=quota)
    assert registry.add(_anonymous("bb"), quota=quota)


async def test_the_replica_wide_cap_stops_a_flood_of_tickets() -> None:
    """验证匿名连接总量受实例级配额上限约束。"""
    registry = ConnectionRegistry()
    quota = AnonymousQuota(max_total=2, max_per_ticket=9)
    for name in ("aa", "bb"):
        assert registry.add(_anonymous(name), quota=quota)

    assert not registry.add(_anonymous("cc"), quota=quota)


async def test_logged_in_connections_ignore_the_anonymous_quota() -> None:
    """验证登录态连接不受匿名配额上限限制。"""
    registry = ConnectionRegistry()
    quota = AnonymousQuota(max_total=1, max_per_ticket=1)
    registry.add(_anonymous("aa"), quota=quota)
    connection, _sent = _connection()

    assert registry.add(connection, quota=quota)


async def test_unbinding_forgets_the_alias_too() -> None:
    """验证解绑主题时会一并清除匿名别名映射。"""
    registry = ConnectionRegistry()
    connection = _anonymous("aa")
    registry.add(connection)
    registry.bind(connection.id, "dashboard:d1", alias="public:aa")
    registry.unbind(connection.id, "dashboard:d1")

    assert connection.outgoing_topic("dashboard:d1") == "dashboard:d1"


async def test_remove_listeners_and_contains_track_connection_lifecycle() -> (
    None
):
    """验证移除监听器与存在性查询能跟踪连接生命周期。"""
    registry = ConnectionRegistry()
    removed: list[uuid.UUID] = []
    registry.add_remove_listener(removed.append)
    registry.add_remove_listener(removed.append)
    connection, _sent = _connection()
    assert not registry.contains(connection.id)

    registry.add(connection)
    assert registry.contains(connection.id)
    assert registry.remove(connection.id) is True
    assert not registry.contains(connection.id)
    assert registry.remove(connection.id) is False
    assert removed == [connection.id]

    registry.discard_remove_listener(removed.append)
    registry.discard_remove_listener(removed.append)
    second, _sent_second = _connection()
    registry.add(second)
    assert registry.remove(second.id) is True
    assert removed == [connection.id]


async def test_close_all_notifies_remove_listeners_for_every_connection() -> (
    None
):
    """验证清空全部连接时会通知每个连接的移除监听器。"""
    registry = ConnectionRegistry()
    removed: list[uuid.UUID] = []
    registry.add_remove_listener(removed.append)
    first, _sent_first = _connection()
    second, _sent_second = _connection()
    registry.add(first)
    registry.add(second)

    await registry.close_all()

    assert set(removed) == {first.id, second.id}
    assert registry.all_connections() == ()


def test_registry_hot_path_operations_are_synchronous() -> None:
    """验证连接注册表纯内存索引操作为同步方法且不持有伪异步锁。"""
    registry = ConnectionRegistry()
    assert not hasattr(registry, "_lock")
    for method in (
        registry.add,
        registry.has_room,
        registry.remove,
        registry.bind,
        registry.unbind,
        registry.unbind_topic,
        registry.subscribers,
        registry.get,
        registry.all_connections,
        registry.anonymous,
    ):
        assert not inspect.iscoroutinefunction(method)

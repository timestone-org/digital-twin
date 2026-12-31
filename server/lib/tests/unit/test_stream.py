"""验证 Redis Stream 适配层的消息解析、消费组操作及异常收敛契约。"""

from typing import Any

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import ResponseError

from lib.errors import DependencyUnavailable
from lib.stream import (
    RedisStream,
    StreamGroup,
    _claim_page,
    _entries,
    _from_read,
)

TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 示例消费组目标
FIELDS = {"month": "2026-01", "traceparent": "00-abc-def-01"}  # 示例消息字段


class FakeRedis:
    """记录调用并按预设回包的内存流驱动替身。"""

    def __init__(self, *, failure: Exception | None = None) -> None:
        """初始化流驱动替身。

        Args: failure。
        """
        self.failure = failure
        self.calls: list[tuple[str, tuple[Any, ...]]] = []
        self.read_reply: Any = []
        self.claim_reply: Any = []
        self.touch_reply: int = 1
        self.groups_reply: Any = []
        self.xrange_reply: Any = []

    def _record(self, name: str, *args: Any) -> None:
        """记录调用并在配置了故障时抛出异常。

        Args: name, args。
        """
        self.calls.append((name, args))
        if self.failure is not None:
            raise self.failure

    async def ping(self) -> bool:
        """模拟连通性检查。"""
        self._record("ping")
        return True

    async def xadd(self, stream: str, fields: Any) -> str:
        """模拟追加流消息并返回条目 ID。

        Args: stream, fields。
        """
        self._record("xadd", stream, fields)
        return "5-0"

    async def xgroup_create(
        self, stream: str, group: str, **options: object
    ) -> None:
        """模拟创建消费组。

        Args: stream, group, options。
        """
        self._record("xgroup_create", stream, group, options)

    async def xreadgroup(
        self, group: str, consumer: str, streams: dict[str, str], **kw: object
    ) -> Any:
        """模拟按消费组读取消息。

        Args: group, consumer, streams, kw。
        """
        self._record("xreadgroup", group, consumer, streams, kw)
        return self.read_reply

    async def xautoclaim(
        self, stream: str, group: str, consumer: str, **kw: object
    ) -> Any:
        """模拟认领滞留消息。

        Args: stream, group, consumer, kw。
        """
        self._record("xautoclaim", stream, group, consumer, kw)
        return self.claim_reply

    async def xack(self, stream: str, group: str, entry_id: str) -> int:
        """模拟确认消息消费。

        Args: stream, group, entry_id。
        """
        self._record("xack", stream, group, entry_id)
        return 1

    async def eval(self, script: str, keys: int, *args: str) -> int:
        """模拟执行原子脚本并返回结果。

        Args: script, keys, args。
        """
        self._record("eval", script, keys, *args)
        return self.touch_reply

    async def xinfo_groups(self, stream: str) -> Any:
        """模拟查询消息流消费组元信息。

        Args: stream。
        """
        self._record("xinfo_groups", stream)
        return self.groups_reply

    async def xrange(
        self,
        stream: str,
        min: str = "-",
        max: str = "+",
        count: int | None = None,
    ) -> Any:
        """模拟按范围查询消息条目。

        Args: stream, min, max, count。
        """
        self._record("xrange", stream, min, max, count)
        return self.xrange_reply

    async def aclose(self) -> None:
        """模拟关闭连接。"""
        self._record("aclose")


def build_stream(fake: FakeRedis) -> RedisStream:
    """构建注入驱动替身的流客户端。

    Args: fake。
    """
    stream = RedisStream(url="redis://127.0.0.1:6379/0")
    stream._client = fake  # pyright: ignore[reportAttributeAccessIssue]
    return stream


def test_a_read_reply_is_unwrapped_from_its_stream_grouping() -> None:
    """验证读取回包会按流分组解包为条目列表。"""
    reply = [["s", [("1-0", FIELDS), ("2-0", FIELDS)]]]
    assert [item.entry_id for item in _from_read(reply)] == ["1-0", "2-0"]


def test_an_empty_read_reply_yields_nothing() -> None:
    """验证空读取回包返回空列表。"""
    assert _from_read(None) == []
    assert _from_read([]) == []


def test_a_claim_reply_takes_the_middle_section() -> None:
    """验证认领回包会提取其中的消息条目列表。"""
    reply = ("0-0", [("7-0", FIELDS)], [])
    assert [item.entry_id for item in _claim_page(reply)[1]] == ["7-0"]


def test_a_short_claim_reply_yields_nothing() -> None:
    """验证结构不完整的认领回包返回空列表。"""
    assert _claim_page(["0-0"])[1] == []


@pytest.mark.parametrize(
    "messages",
    [None, [("1-0",)], [("1-0", "not-a-dict")]],
    ids=["none", "short-pair", "non-dict-fields"],
)
def test_malformed_entries_are_skipped(messages: Any) -> None:
    """验证畸形消息条目会被跳过。

    Args: messages。
    """
    assert _entries(messages) == []


def test_entry_fields_come_back_as_text() -> None:
    """验证消息字段值统一转换为字符串。"""
    found = _entries([("1-0", {"month": "2026-01", "count": 3})])
    assert found[0].fields == {"month": "2026-01", "count": "3"}


async def test_publishing_returns_the_entry_id() -> None:
    """验证发布消息会返回生成的条目 ID。"""
    fake = FakeRedis()
    assert await build_stream(fake).publish("s", FIELDS) == "5-0"
    assert fake.calls[0][0] == "xadd"


async def test_creating_a_group_makes_the_stream_when_missing() -> None:
    """验证创建消费组时会同时允许自动建流。"""
    fake = FakeRedis()
    await build_stream(fake).ensure_group(TARGET)
    assert fake.calls[0][1][2] == {"id": "0", "mkstream": True}


async def test_an_existing_group_is_treated_as_ready() -> None:
    """验证消费组已存在时视为就绪且不抛出异常。"""
    fake = FakeRedis(failure=ResponseError("BUSYGROUP already exists"))
    await build_stream(fake).ensure_group(TARGET)
    assert fake.calls[0][0] == "xgroup_create"


async def test_another_group_error_becomes_unavailable() -> None:
    """验证其他建组错误收敛为依赖不可用异常。"""
    fake = FakeRedis(failure=ResponseError("WRONGTYPE"))
    with pytest.raises(DependencyUnavailable):
        await build_stream(fake).ensure_group(TARGET)


async def test_a_connection_failure_while_creating_a_group_is_converted() -> (
    None
):
    """验证建组连接异常收敛为依赖不可用异常。"""
    fake = FakeRedis(failure=RedisConnectionError("down"))
    with pytest.raises(DependencyUnavailable):
        await build_stream(fake).ensure_group(TARGET)


async def test_reading_passes_the_new_messages_marker() -> None:
    """验证读取操作会请求未派发的新消息。"""
    fake = FakeRedis()
    fake.read_reply = [["s", [("1-0", FIELDS)]]]
    found = await build_stream(fake).read_group(TARGET, count=4, block_ms=10)
    assert [item.entry_id for item in found] == ["1-0"]
    assert fake.calls[0][1][2] == {"s": ">"}


async def test_claiming_passes_the_idle_threshold() -> None:
    """验证认领操作会传递最小空闲时间阈值。"""
    fake = FakeRedis()
    fake.claim_reply = ("0-0", [("1-0", FIELDS)], [])
    found = await build_stream(fake).claim_stale(
        TARGET, min_idle_ms=60000, count=4
    )
    assert [item.entry_id for item in found] == ["1-0"]
    assert fake.calls[0][1][3]["min_idle_time"] == 60000


async def test_claiming_continues_from_the_returned_cursor() -> None:
    """验证后续认领会从上一轮返回的游标继续扫描。"""
    fake = FakeRedis()
    stream = build_stream(fake)
    fake.claim_reply = ("11-0", [], [])
    assert await stream.claim_stale(TARGET, min_idle_ms=60_000, count=1) == []
    fake.claim_reply = ("0-0", [("11-0", FIELDS)], [])
    found = await stream.claim_stale(TARGET, min_idle_ms=60_000, count=1)

    assert [item.entry_id for item in found] == ["11-0"]
    first_options = fake.calls[0][1][3]
    second_options = fake.calls[1][1][3]
    assert first_options["start_id"] == "0-0"
    assert second_options["start_id"] == "11-0"


async def test_acking_names_the_stream_and_group() -> None:
    """验证确认消息时会传递流名、消费组名与条目 ID。"""
    fake = FakeRedis()
    await build_stream(fake).ack(TARGET, "1-0")
    assert fake.calls[0] == ("xack", ("s", "g", "1-0"))


async def test_touching_resets_pending_idle_without_loading_the_body() -> None:
    """验证续期待确认消息会执行归属校验与空闲重置。"""
    fake = FakeRedis()
    assert await build_stream(fake).touch(TARGET, "1-0") is True
    name, args = fake.calls[0]
    assert name == "eval"
    assert args[1:] == (1, "s", "g", "c", "1-0")
    assert "XPENDING" in args[0]
    assert "XCLAIM" in args[0]


async def test_touching_reports_lost_ownership() -> None:
    """验证失去消息归属时续期返回假。"""
    fake = FakeRedis()
    fake.touch_reply = 0
    assert await build_stream(fake).touch(TARGET, "1-0") is False


async def test_owned_ack_checks_owner_and_acks_in_one_script() -> None:
    """验证带归属校验的确认操作会核对持有者并完成确认。"""
    fake = FakeRedis()
    assert await build_stream(fake).ack_if_owned(TARGET, "1-0") is True
    name, args = fake.calls[0]
    assert name == "eval"
    assert args[1:] == (1, "s", "g", "c", "1-0")
    assert "XPENDING" in args[0]
    assert "XACK" in args[0]


async def test_owned_ack_reports_lost_ownership() -> None:
    """验证失去消息归属时带校验确认返回假。"""
    fake = FakeRedis()
    fake.touch_reply = 0
    assert await build_stream(fake).ack_if_owned(TARGET, "1-0") is False


async def test_a_driver_error_becomes_dependency_unavailable() -> None:
    """验证驱动异常会收敛为依赖不可用错误。"""
    fake = FakeRedis(failure=RedisConnectionError("down"))
    with pytest.raises(DependencyUnavailable):
        await build_stream(fake).publish("s", FIELDS)


async def test_ping_reports_unreachable_without_raising() -> None:
    """验证依赖不可达时探活返回假而不抛出异常。"""
    fake = FakeRedis(failure=RedisConnectionError("down"))
    assert await build_stream(fake).ping() is False


async def test_ping_reports_reachable() -> None:
    """验证依赖可达时探活返回真。"""
    assert await build_stream(FakeRedis()).ping() is True


async def test_closing_releases_the_pool() -> None:
    """验证关闭操作会释放底层连接资源。"""
    fake = FakeRedis()
    await build_stream(fake).close()
    assert fake.calls[0][0] == "aclose"


def test_a_malformed_stream_grouping_is_skipped() -> None:
    """验证畸形的流分组会被跳过。"""
    assert _from_read([["s"]]) == []


async def test_group_idle_checks_pending_lag_and_missing_lag_fallback() -> None:
    """验证消费组空闲判定正确处理待确认、积压与缺失 lag 的回退扫描。"""
    fake = FakeRedis()
    fake.groups_reply = [
        {"name": "g", "pending": 0, "lag": 0, "last-delivered-id": "5-0"}
    ]
    assert await build_stream(fake).is_group_idle(TARGET) is True

    fake_pending = FakeRedis()
    fake_pending.groups_reply = [
        {"name": "g", "pending": 1, "lag": 0, "last-delivered-id": "5-0"}
    ]
    assert await build_stream(fake_pending).is_group_idle(TARGET) is False

    fake_lag = FakeRedis()
    fake_lag.groups_reply = [
        {"name": "g", "pending": 0, "lag": 2, "last-delivered-id": "5-0"}
    ]
    assert await build_stream(fake_lag).is_group_idle(TARGET) is False

    fake_unknown_empty = FakeRedis()
    fake_unknown_empty.groups_reply = [
        {"name": "g", "pending": 0, "lag": None, "last-delivered-id": "5-0"}
    ]
    fake_unknown_empty.xrange_reply = []
    assert await build_stream(fake_unknown_empty).is_group_idle(TARGET) is True
    assert fake_unknown_empty.calls[1] == ("xrange", ("s", "(5-0", "+", 1))

    fake_unknown_unread = FakeRedis()
    fake_unknown_unread.groups_reply = [
        {"name": "g", "pending": 0, "lag": None, "last-delivered-id": "5-0"}
    ]
    fake_unknown_unread.xrange_reply = [("6-0", FIELDS)]
    assert (
        await build_stream(fake_unknown_unread).is_group_idle(TARGET) is False
    )


async def test_group_idle_handles_missing_key_group_and_redis_errors() -> None:
    """验证缺失流、缺失消费组返回非空闲，驱动错误收敛为依赖不可用。"""
    missing_group = FakeRedis()
    missing_group.groups_reply = [{"name": "other", "pending": 0, "lag": 0}]
    assert await build_stream(missing_group).is_group_idle(TARGET) is False

    missing_key = FakeRedis(failure=ResponseError("ERR no such key"))
    assert await build_stream(missing_key).is_group_idle(TARGET) is False

    wrong_type = FakeRedis(failure=ResponseError("WRONGTYPE"))
    with pytest.raises(DependencyUnavailable):
        await build_stream(wrong_type).is_group_idle(TARGET)

    broken = FakeRedis(failure=RedisConnectionError("down"))
    with pytest.raises(DependencyUnavailable):
        await build_stream(broken).is_group_idle(TARGET)

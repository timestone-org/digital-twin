"""验证归档落库器的提交顺序、坏行隔离、故障降级与主备停排契约。

设计背景见 COLLECT_DESIGN.md §4.3。
"""

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy.exc import DataError, OperationalError, StatementError

from collector_server.apps.collect.archive.writer import (
    MAX_ROUNDS_PER_FLUSH,
    ArchiveWriter,
    WriterOptions,
    to_row,
)
from collector_server.stream import StreamEntry, stream_key
from lib.errors import DependencyUnavailable

SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 测试数据源标识
TS_MS = 1_767_323_045_000  # 测试固定毫秒时间戳
LONG_INTERVAL_MS = 60_000  # 抑制自动刷写的长周期毫秒数
OUT_OF_RANGE_TS_MS = 10**15  # 超出日期值域的异常毫秒时间戳


class EndlessStream:
    """持续产出新记录的模拟归档流，用于验证单轮排流上限。"""

    def __init__(self) -> None:
        """初始化读取次数与已删除键记录。"""
        self.reads = 0
        self.deleted: list[str] = []

    async def keys(self) -> list[str]:
        """返回固定的测试数据源流键列表。"""
        return [stream_key(SOURCE_ID)]

    async def read(self, key: str, *, count: int) -> list[StreamEntry]:
        """每次调用返回一条新生成的流记录。

        Args: key, count。
        """
        self.reads += 1
        entry = StreamEntry(entry_id=f"{key}-{self.reads}", rows=(payload(),))
        return [entry][:count]

    async def delete(self, key: str, entry_ids: Sequence[str]) -> int:
        """记录删除请求并返回被删除标识数量。

        Args: key, entry_ids。
        """
        self.deleted.append(key)
        return len(entry_ids)


def make_writer(stream: Any, store: Any) -> ArchiveWriter:
    """创建使用长刷新周期的测试归档落库器。

    Args: stream, store。
    """
    return ArchiveWriter(
        stream=stream,
        store=store,
        options=WriterOptions(flush_interval_ms=LONG_INTERVAL_MS),
    )


def payload(**overrides: object) -> dict[str, object]:
    """构造一行完整的归档流测试载荷。

    Args: **overrides。
    """
    row: dict[str, object] = {
        "point_code": "outlet_temp",
        "value": 21.5,
        "ts_ms": TS_MS,
        "quality": "good",
    }
    row.update(overrides)
    return row


def test_a_row_carries_the_source_from_the_stream_key() -> None:
    """验证解码后的归档行携带流键对应的数据源标识。"""
    row = to_row(SOURCE_ID, payload())
    assert row is not None
    assert row["source_id"] == SOURCE_ID


def test_the_timestamp_lands_as_utc() -> None:
    """验证时间戳会解码为协调世界时时间对象。"""
    row = to_row(SOURCE_ID, payload(ts_ms=0))
    assert row is not None
    assert row["ts"] == datetime(1970, 1, 1, tzinfo=UTC)


def test_a_numeric_value_goes_to_the_number_column() -> None:
    """验证数值型读数写入数值列。"""
    row = to_row(SOURCE_ID, payload(value=21.5))
    assert row is not None
    assert (row["value_num"], row["value_text"]) == (21.5, None)


def test_a_structured_value_goes_to_the_text_column() -> None:
    """验证结构化读数序列化写入文本列。"""
    row = to_row(SOURCE_ID, payload(value=["a", 1]))
    assert row is not None
    assert (row["value_num"], row["value_text"]) == (None, '["a", 1]')


def test_a_null_reading_keeps_only_the_time_and_quality() -> None:
    """验证空值读数仅保留时间与质量信息。"""
    row = to_row(SOURCE_ID, payload(value=None, quality="bad"))
    assert row is not None
    assert (row["value_num"], row["value_text"], row["quality"]) == (
        None,
        None,
        "bad",
    )


def test_an_unknown_quality_word_is_read_as_bad() -> None:
    """验证未知质量标识会归一化为坏质量。"""
    row = to_row(SOURCE_ID, payload(quality="excellent"))
    assert row is not None
    assert row["quality"] == "bad"


def test_a_row_without_a_point_code_is_refused() -> None:
    """验证缺少点位编码的记录会被拒绝解码。"""
    assert to_row(SOURCE_ID, payload(point_code="")) is None


def test_a_row_whose_time_is_a_boolean_is_refused() -> None:
    """验证时间戳为布尔值的记录会被拒绝解码。"""
    assert to_row(SOURCE_ID, payload(ts_ms=True)) is None


def test_a_row_whose_time_is_missing_is_refused() -> None:
    """验证缺少时间戳的记录会被拒绝解码。"""
    assert to_row(SOURCE_ID, {"point_code": "outlet_temp"}) is None


@pytest.mark.parametrize(
    "ts_ms", [OUT_OF_RANGE_TS_MS, -OUT_OF_RANGE_TS_MS], ids=["future", "past"]
)
def test_a_row_whose_time_is_outside_the_calendar_is_refused(
    ts_ms: int,
) -> None:
    """验证超出日期值域的时间戳会被拒绝解码。

    Args: ts_ms。
    """
    assert to_row(SOURCE_ID, payload(ts_ms=ts_ms)) is None


async def test_an_impossible_time_does_not_block_the_whole_stream(
    archive_stream: Any, history_store: Any
) -> None:
    """验证含非法时间戳的记录被丢弃且不阻塞同流正常记录。

    Args: archive_stream, history_store。
    """
    entry_id = archive_stream.load(
        SOURCE_ID, [payload(ts_ms=OUT_OF_RANGE_TS_MS), payload()]
    )
    writer = make_writer(archive_stream, history_store)
    await writer.flush_once()
    assert archive_stream.deleted == [(stream_key(SOURCE_ID), (entry_id,))]
    assert (writer.dropped, writer.written) == (1, 1)


async def test_entries_are_deleted_only_after_the_rows_are_stored(
    archive_stream: Any, history_store: Any
) -> None:
    """验证记录成功落库后才会从归档流删除。

    Args: archive_stream, history_store。
    """
    entry_id = archive_stream.load(SOURCE_ID, [payload()])
    await make_writer(archive_stream, history_store).flush_once()
    assert archive_stream.deleted == [(stream_key(SOURCE_ID), (entry_id,))]


async def test_a_failed_write_leaves_the_entries_in_the_stream(
    archive_stream: Any, history_store: Any
) -> None:
    """验证落库失败时保留归档流中的原始记录。

    Args: archive_stream, history_store。
    """
    archive_stream.load(SOURCE_ID, [payload()])
    history_store.error = DependencyUnavailable("数据库暂时不可用")
    await make_writer(archive_stream, history_store).flush_once()
    assert archive_stream.deleted == []


async def test_a_failed_write_is_not_counted_as_written(
    archive_stream: Any, history_store: Any
) -> None:
    """验证落库失败时写入计数保持为零。

    Args: archive_stream, history_store。
    """
    archive_stream.load(SOURCE_ID, [payload()])
    history_store.error = DependencyUnavailable("数据库暂时不可用")
    writer = make_writer(archive_stream, history_store)
    await writer.flush_once()
    assert writer.written == 0


async def test_a_stream_that_cannot_be_listed_only_skips_this_round(
    archive_stream: Any, history_store: Any
) -> None:
    """验证列举流键失败时本轮安全跳过并返回零。

    Args: archive_stream, history_store。
    """
    archive_stream.keys_error = DependencyUnavailable("缓存服务暂时不可用")
    assert await make_writer(archive_stream, history_store).flush_once() == 0


async def test_a_read_failure_only_skips_this_round(
    archive_stream: Any, history_store: Any
) -> None:
    """验证读取归档流失败时本轮安全跳过并返回零。

    Args: archive_stream, history_store。
    """
    archive_stream.load(SOURCE_ID, [payload()])
    archive_stream.read_error = DependencyUnavailable("缓存服务暂时不可用")
    assert await make_writer(archive_stream, history_store).flush_once() == 0


async def test_a_broken_row_is_dropped_so_the_stream_keeps_moving(
    archive_stream: Any, history_store: Any
) -> None:
    """验证无法解码的损坏记录会被丢弃并放行后续有效记录。

    Args: archive_stream, history_store。
    """
    archive_stream.load(SOURCE_ID, [payload(ts_ms="not-a-time"), payload()])
    writer = make_writer(archive_stream, history_store)
    await writer.flush_once()
    assert (writer.dropped, writer.written) == (1, 1)


async def test_a_key_that_is_not_ours_is_left_alone(
    archive_stream: Any, history_store: Any
) -> None:
    """验证非归档流命名空间的键会被忽略。

    Args: archive_stream, history_store。
    """
    archive_stream.entries["collect:snapshot:not-a-stream"] = []
    assert await make_writer(archive_stream, history_store).flush_once() == 0


async def test_every_source_stream_is_drained_in_one_round(
    archive_stream: Any, history_store: Any
) -> None:
    """验证单轮刷新会处理全部数据源对应的归档流。

    Args: archive_stream, history_store。
    """
    other_id = UUID("0192f000-0000-7000-8000-000000000002")
    archive_stream.load(SOURCE_ID, [payload()])
    archive_stream.load(other_id, [payload()])
    assert await make_writer(archive_stream, history_store).flush_once() == 2


async def test_rows_reach_the_store_in_the_order_they_were_produced(
    archive_stream: Any, history_store: Any
) -> None:
    """验证记录按产出顺序送入历史存储。

    Args: archive_stream, history_store。
    """
    archive_stream.load(
        SOURCE_ID, [payload(value=1.0), payload(value=2.0, ts_ms=TS_MS + 1)]
    )
    await make_writer(archive_stream, history_store).flush_once()
    assert [row["value_num"] for row in history_store.rows] == [1.0, 2.0]


async def test_one_stream_cannot_hold_the_round_forever(
    history_store: Any,
) -> None:
    """验证单条持续产出的流受单轮读取轮次上限约束。

    Args: history_store。
    """
    stream = EndlessStream()
    written = await make_writer(stream, history_store).flush_once()
    assert (stream.reads, written) == (
        MAX_ROUNDS_PER_FLUSH,
        MAX_ROUNDS_PER_FLUSH,
    )


async def test_the_stream_is_drained_when_the_writer_stops(
    archive_stream: Any, history_store: Any
) -> None:
    """验证落库器停止前会排空待写归档流。

    Args: archive_stream, history_store。
    """
    writer = make_writer(archive_stream, history_store)
    await writer.start()
    archive_stream.load(SOURCE_ID, [payload()])
    await writer.stop()
    assert writer.written == 1


class _PoisonRejectingStore:
    """对指定毒丸点位抛不可恢复错误、其余记录正常接收的模拟存储。"""

    def __init__(
        self,
        poison_code: str,
        error: Exception,
        *,
        transient_on_code: str | None = None,
    ) -> None:
        """初始化毒丸点位、异常与可选瞬时故障触发点位。

        Args: poison_code, error, transient_on_code。
        """
        self.poison_code = poison_code
        self.error = error
        self.transient_on_code = transient_on_code
        self.rows: list[Mapping[str, Any]] = []
        self.calls = 0

    async def store(self, rows: Sequence[Mapping[str, Any]]) -> int:
        """根据记录内容返回成功数量或抛出指定异常。

        Args: rows。
        """
        self.calls += 1
        if any(row["point_code"] == self.poison_code for row in rows):
            raise self.error
        if self.transient_on_code is not None and any(
            row["point_code"] == self.transient_on_code for row in rows
        ):
            raise DependencyUnavailable("数据库瞬时不可用")
        self.rows.extend(rows)
        return len(rows)


class _SqlStateError(Exception):
    """模拟携带数据库错误码属性的底层异常。"""

    def __init__(self, sqlstate: str) -> None:
        """初始化错误码与异常消息。

        Args: sqlstate。
        """
        super().__init__(f"pg error {sqlstate}")
        self.sqlstate = sqlstate


@pytest.mark.parametrize(
    "error",
    [
        UnicodeEncodeError("utf-8", "\ud800", 0, 1, "surrogates not allowed"),
        DataError("INSERT", {}, ValueError("invalid byte sequence")),
        StatementError(
            "bind failed",
            "INSERT",
            {},
            UnicodeEncodeError("utf-8", "\ud800", 0, 1, "surrogate"),
        ),
        StatementError("data error", "INSERT", {}, _SqlStateError("22021")),
    ],
    ids=["unicode-encode", "sa-data-error", "sa-stmt-unicode", "pg-22021"],
)
async def test_unrecoverable_row_error_isolates_poison_and_advances_stream(
    archive_stream: Any, error: Exception
) -> None:
    """验证不可恢复行错误会隔离坏记录并继续推进正常记录。

    Args: archive_stream, error。
    """
    entry_id = archive_stream.load(
        SOURCE_ID,
        [
            payload(point_code="good_1", ts_ms=TS_MS),
            payload(point_code="poison", value="bad\ud800", ts_ms=TS_MS + 1),
            payload(point_code="good_2", ts_ms=TS_MS + 2),
        ],
    )
    store = _PoisonRejectingStore("poison", error)
    writer = make_writer(archive_stream, store)
    written = await writer.flush_once()
    assert written == 2
    assert (writer.written, writer.dropped) == (2, 1)
    assert [row["point_code"] for row in store.rows] == ["good_1", "good_2"]
    assert archive_stream.deleted == [(stream_key(SOURCE_ID), (entry_id,))]


async def test_single_poison_row_is_dropped_without_retrying_forever(
    archive_stream: Any,
) -> None:
    """验证单条不可恢复坏记录会被直接丢弃而不无限重试。

    Args: archive_stream。
    """
    entry_id = archive_stream.load(
        SOURCE_ID,
        [payload(point_code="poison", value="bad\ud800")],
    )
    store = _PoisonRejectingStore(
        "poison",
        UnicodeEncodeError("utf-8", "\ud800", 0, 1, "surrogates not allowed"),
    )
    writer = make_writer(archive_stream, store)
    assert await writer.flush_once() == 0
    assert store.calls == 1
    assert (writer.written, writer.dropped) == (0, 1)
    assert archive_stream.deleted == [(stream_key(SOURCE_ID), (entry_id,))]


async def test_transient_error_during_isolation_keeps_entries_for_retry(
    archive_stream: Any,
) -> None:
    """验证隔离期间遇到瞬时故障会保留流记录供下轮重试。

    Args: archive_stream。
    """
    archive_stream.load(
        SOURCE_ID,
        [
            payload(point_code="good_1", ts_ms=TS_MS),
            payload(point_code="poison", ts_ms=TS_MS + 1),
            payload(point_code="flaky", ts_ms=TS_MS + 2),
        ],
    )
    store = _PoisonRejectingStore(
        "poison",
        DataError("INSERT", {}, ValueError("bad encoding")),
        transient_on_code="flaky",
    )
    writer = make_writer(archive_stream, store)
    await writer.flush_once()
    assert archive_stream.deleted == []


@pytest.mark.parametrize(
    "error",
    [
        OperationalError("INSERT", {}, OSError("connection reset")),
        TimeoutError("db timeout"),
        DataError(
            "INSERT",
            {},
            ValueError("disconnected"),
            connection_invalidated=True,
        ),
    ],
    ids=["operational", "timeout", "invalidated-connection"],
)
async def test_transient_db_errors_never_isolate_or_delete_entries(
    archive_stream: Any, history_store: Any, error: Exception
) -> None:
    """验证瞬时数据库故障不会触发毒丸隔离或删除流记录。

    Args: archive_stream, history_store, error。
    """
    archive_stream.load(SOURCE_ID, [payload(), payload(ts_ms=TS_MS + 1)])
    history_store.error = error
    writer = make_writer(archive_stream, history_store)
    await writer.flush_once()
    assert archive_stream.deleted == []
    assert (writer.written, writer.dropped) == (0, 0)


class _StubLeadership:
    """模拟主备身份与正常关停让主状态的桩对象。"""

    def __init__(
        self, *, is_leader: bool, has_released_for_shutdown: bool = False
    ) -> None:
        """初始化当前主身份与关停让主标志。

        Args: is_leader, has_released_for_shutdown。
        """
        self.is_leader = is_leader
        self.has_released_for_shutdown = has_released_for_shutdown


async def test_standby_replica_never_consumes_archive_streams(
    archive_stream: Any, history_store: Any
) -> None:
    """验证热备副本在运行与关停期间均不消费归档流。

    Args: archive_stream, history_store。
    """
    archive_stream.load(SOURCE_ID, [payload()])
    writer = make_writer(archive_stream, history_store)
    writer.bind_leadership(_StubLeadership(is_leader=False))

    await writer.start()
    assert await writer.flush_once() == 0
    await writer.stop()

    assert writer.written == 0
    assert history_store.rows == []
    assert archive_stream.deleted == []


async def test_graceful_shutdown_drains_tail_frames_after_lease_release(
    archive_stream: Any, history_store: Any
) -> None:
    """验证主副本正常关停让出租约后仍会排空补交的尾帧。

    Args: archive_stream, history_store。
    """
    archive_stream.load(SOURCE_ID, [payload()])
    leadership = _StubLeadership(
        is_leader=False, has_released_for_shutdown=True
    )
    writer = make_writer(archive_stream, history_store)
    writer.bind_leadership(leadership)

    assert await writer.flush_once() == 0
    await writer.stop()

    assert writer.written == 1
    assert len(history_store.rows) == 1
    assert len(archive_stream.deleted) == 1


async def test_writer_stops_draining_when_leadership_is_lost_mid_round(
    history_store: Any,
) -> None:
    """验证排流途中失主时立刻停止拉取后续批次。

    Args: history_store。
    """
    leadership = _StubLeadership(is_leader=True)

    class _DropOnSecondRead(EndlessStream):
        """在首次读取后模拟失去主身份的测试流。"""

        async def read(self, key: str, *, count: int) -> list[StreamEntry]:
            """读取记录后将主身份置为失效。

            Args: key, count。
            """
            entries = await super().read(key, count=count)
            leadership.is_leader = False
            return entries

    stream = _DropOnSecondRead()
    writer = make_writer(stream, history_store)
    writer.bind_leadership(leadership)

    written = await writer.flush_once()
    assert (stream.reads, written) == (1, 1)

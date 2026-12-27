"""验证快照缓冲、原子交换、批量刷新、续期清理与写失败隔离契约。"""

import asyncio
import json
from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID, uuid4

import pytest

from collector_server.apps.collect.runtime.sink import (
    SnapshotSink,
    ValueBuffer,
    encode_fields,
)
from collector_server.snapshot import RedisSnapshotStore
from lib.errors import DependencyUnavailable

TS_MS = 1_767_323_045_000  # 测试用基准时间戳
WAIT_S = 5.0  # 异步事件等待超时秒数


class ExplodingStore:
    """首次写入抛出非领域异常并在后续恢复正常的假存储。"""

    lease_token: str | None = "test-epoch"

    def __init__(self) -> None:
        """初始化异常存储的记录与事件状态。"""
        self.writes: list[tuple[UUID, dict[str, str]]] = []
        self.touched: list[UUID] = []
        self.ttl_s = 0
        self.exploded = asyncio.Event()
        self.settled = asyncio.Event()

    async def write_many(
        self,
        batch: Mapping[UUID, Mapping[str, str]],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """批量写入快照并在首次调用时抛出运行期异常。

        Args: batch, ttl_s, lease_token。
        """
        if lease_token != self.lease_token:
            return
        if not self.exploded.is_set():
            self.exploded.set()
            raise RuntimeError("Redis 客户端炸了")
        self.ttl_s = ttl_s
        for source_id, fields in batch.items():
            self.writes.append((source_id, dict(fields)))
        self.settled.set()

    async def touch(
        self,
        source_ids: Sequence[UUID],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """为指定数据源续期快照。Args: source_ids, ttl_s, lease_token。"""
        if lease_token != self.lease_token:
            return
        self.ttl_s = ttl_s
        self.touched.extend(source_ids)


class RecordingStore:
    """记录写入、续期、删除与字段收敛调用的假快照存储。"""

    lease_token: str | None = "test-epoch"

    def __init__(
        self,
        *,
        failures: int = 0,
        drop_failures: int = 0,
        touch_failures: int = 0,
        drop_error: Exception | None = None,
    ) -> None:
        """初始化假快照存储及故障注入计数。

        Args: failures, drop_failures, touch_failures, drop_error。
        """
        self.writes: list[tuple[UUID, dict[str, str]]] = []
        self.batches: list[tuple[UUID, ...]] = []
        self.dropped: list[UUID] = []
        self.touched: list[tuple[UUID, ...]] = []
        self.reconciled: list[tuple[UUID, frozenset[str]]] = []
        self.retain_failures = 0
        self.failures = failures
        self.drop_failures = drop_failures
        self.touch_failures = touch_failures
        self.drop_error = drop_error or DependencyUnavailable(
            "缓存服务暂时不可用"
        )

    async def write_many(
        self,
        batch: Mapping[UUID, Mapping[str, str]],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """记录批量快照写入或按计数注入失败。

        Args: batch, ttl_s, lease_token。
        """
        if lease_token != self.lease_token:
            return
        if self.failures > 0:
            self.failures -= 1
            raise DependencyUnavailable("缓存服务暂时不可用")
        self.ttl_s = ttl_s
        self.batches.append(tuple(batch))
        for source_id, fields in batch.items():
            self.writes.append((source_id, dict(fields)))

    async def touch(
        self,
        source_ids: Sequence[UUID],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """记录批量续期或按计数注入异常。

        Args: source_ids, ttl_s, lease_token。
        """
        if lease_token != self.lease_token:
            return
        if self.touch_failures > 0:
            self.touch_failures -= 1
            raise RuntimeError("Redis 客户端炸了")
        self.ttl_s = ttl_s
        self.touched.append(tuple(source_ids))

    async def drop(
        self, source_id: UUID, *, lease_token: str | None = None
    ) -> None:
        """记录数据源快照删除或按计数注入异常。Args: source_id, lease_token。"""
        if lease_token != self.lease_token:
            return
        if self.drop_failures > 0:
            self.drop_failures -= 1
            raise self.drop_error
        self.dropped.append(source_id)

    async def retain_fields(
        self,
        source_id: UUID,
        point_codes: frozenset[str],
        *,
        lease_token: str | None = None,
    ) -> None:
        """记录字段收敛请求或按计数注入异常。

        Args: source_id, point_codes, lease_token。
        """
        if lease_token != self.lease_token:
            return
        self.reconciled.append((source_id, point_codes))
        if self.retain_failures > 0:
            self.retain_failures -= 1
            raise DependencyUnavailable("缓存服务暂时不可用")

    async def close(self) -> None:
        """关闭假快照存储。"""
        return None  # noqa: RET501


class BlockingStore:
    """可在写入过程阻塞以观测并发操作顺序的假快照存储。"""

    lease_token: str | None = "test-epoch"

    def __init__(self) -> None:
        """初始化阻塞存储状态与同步事件。"""
        self.calls: list[tuple[str, UUID]] = []
        self.written: dict[str, str] = {}
        self.ttl_s = 0
        self.entered = asyncio.Event()
        self.released = asyncio.Event()

    @property
    def order(self) -> list[str]:
        """返回按发生顺序排列的操作名称列表。"""
        return [name for name, _ in self.calls]

    async def write_many(
        self,
        batch: Mapping[UUID, Mapping[str, str]],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """阻塞等待放行后记录写入操作。Args: batch, ttl_s, lease_token。"""
        if lease_token != self.lease_token:
            return
        self.entered.set()
        await self.released.wait()
        self.ttl_s = ttl_s
        for source_id, fields in batch.items():
            self.written = dict(fields)
            self.calls.append(("write", source_id))

    async def touch(
        self,
        source_ids: Sequence[UUID],
        *,
        ttl_s: int,
        lease_token: str | None = None,
    ) -> None:
        """记录续期操作顺序。Args: source_ids, ttl_s, lease_token。"""
        if lease_token != self.lease_token:
            return
        self.ttl_s = ttl_s
        self.calls.extend(("touch", source_id) for source_id in source_ids)

    async def drop(
        self, source_id: UUID, *, lease_token: str | None = None
    ) -> None:
        """记录删除操作顺序。Args: source_id, lease_token。"""
        if lease_token != self.lease_token:
            return
        self.calls.append(("drop", source_id))

    async def retain_fields(
        self,
        source_id: UUID,
        point_codes: frozenset[str],
        *,
        lease_token: str | None = None,
    ) -> None:
        """忽略字段收敛调用。Args: source_id, point_codes, lease_token。"""
        if lease_token != self.lease_token:
            return
        del source_id, point_codes

    async def close(self) -> None:
        """关闭阻塞存储。"""
        return None  # noqa: RET501


class Liveness:
    """快照续期所需的租约与数据源在线状态替身。"""

    def __init__(self, *online: UUID) -> None:
        """初始化主节点标记与在线数据源集合。Args: online。"""
        self.is_leader = True
        self.online = set(online)

    def is_online(self, source_id: UUID) -> bool:
        """判断指定数据源是否在线。Args: source_id。"""
        return source_id in self.online


def test_later_value_wins_inside_one_window() -> None:
    """验证同一窗口内同一点位的后到值覆盖先到值。"""
    buffer = ValueBuffer()
    buffer.record("temp", 1.0, TS_MS, "good")
    buffer.record("temp", 2.0, TS_MS + 10, "good")
    assert buffer.swap() == {"temp": (2.0, TS_MS + 10, "good")}


def test_swap_leaves_an_empty_window_behind() -> None:
    """验证窗口交换后原有缓冲被清空。"""
    buffer = ValueBuffer()
    buffer.record("temp", 1.0, TS_MS, "good")
    buffer.swap()
    assert buffer.swap() == {}


def test_buffer_size_counts_points_not_readings() -> None:
    """验证缓冲大小按点位去重计数。"""
    buffer = ValueBuffer()
    buffer.record("temp", 1.0, TS_MS, "good")
    buffer.record("temp", 2.0, TS_MS, "good")
    buffer.record("flow", 3.0, TS_MS, "bad")
    assert buffer.size() == 2


def test_encoded_field_carries_value_time_and_quality() -> None:
    """验证字段编码结果包含值、时间戳与质量标记。"""
    encoded = encode_fields({"temp": (21.5, TS_MS, "uncertain")})
    assert json.loads(encoded["temp"]) == {
        "value": 21.5,
        "ts_ms": TS_MS,
        "quality": "uncertain",
    }


def test_unserializable_value_falls_back_to_text() -> None:
    """验证不可序列化值会降级为文本编码。"""
    encoded = encode_fields({"temp": (object(), TS_MS, "good")})
    assert json.loads(encoded["temp"])["value"].startswith("<object object")


def test_encode_fields_sanitizes_non_finite_surrogates_and_keeps_int64() -> (
    None
):
    """验证字段编码清洗非有限浮点与孤立代理项并保留 64 位整数。"""
    int64_max = (1 << 63) - 1
    encoded = encode_fields(
        {
            "nan_p": (float("nan"), TS_MS, "good"),
            "inf_p": (float("inf"), TS_MS, "good"),
            "surrogate_p": ("bad\ud800text", TS_MS, "good"),
            "int64_p": (int64_max, TS_MS, "good"),
        }
    )
    for raw in encoded.values():
        raw.encode("utf-8")
        assert "NaN" not in raw
        assert "Infinity" not in raw
    assert json.loads(encoded["nan_p"])["value"] is None
    assert json.loads(encoded["inf_p"])["value"] is None
    assert json.loads(encoded["surrogate_p"])["value"] == "bad\ufffdtext"
    assert json.loads(encoded["int64_p"])["value"] == int64_max


async def test_flush_writes_every_source_that_has_readings() -> None:
    """验证刷新会写出所有有新读数的数据源。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    first, second = uuid4(), uuid4()
    sink.sink_for(first)("temp", 1.0, TS_MS, "good")
    sink.sink_for(second)("flow", 2.0, TS_MS, "good")
    await sink.flush_once()
    assert sorted(source_id for source_id, _ in store.writes) == sorted(
        [first, second]
    )


@pytest.mark.parametrize("is_recovered", [False, True])
async def test_point_invalidation_survives_one_failed_snapshot_write(
    is_recovered: bool,
) -> None:
    """验证点位失效在单次快照写失败后仍会被重试或被新读数覆盖。

    Args: is_recovered。
    """
    store = RecordingStore()
    source_id = uuid4()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    record = sink.sink_for(source_id)
    record("temp", 1.0, TS_MS, "good")
    await sink.flush_once()

    store.failures = 1
    sink.invalidate_point(source_id, "temp")
    await sink.flush_once()
    if is_recovered:
        record("temp", 2.0, TS_MS + 10, "good")
    await sink.flush_once()

    value = json.loads(store.writes[-1][1]["temp"])
    expected = (2.0, "good") if is_recovered else (None, "bad")
    assert (value["value"], value["quality"]) == expected


async def test_one_flush_writes_one_batch_whatever_the_source_count() -> None:
    """验证无论数据源数量多少单次刷新仅合并提交一个批次。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    first, second, third = uuid4(), uuid4(), uuid4()
    for source_id, code in ((first, "temp"), (second, "flow"), (third, "rpm")):
        sink.sink_for(source_id)(code, 1.0, TS_MS, "good")

    await sink.flush_once()

    assert len(store.batches) == 1
    assert set(store.batches[0]) == {first, second, third}


async def test_a_flush_with_nothing_to_write_touches_no_batch() -> None:
    """验证无待写读数时刷新不会发起空批次写入。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    sink.sink_for(uuid4())
    await sink.flush_once()
    assert store.batches == []


async def test_flush_skips_sources_without_new_readings() -> None:
    """验证刷新跳过没有新读数的数据源写入。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    sink.sink_for(uuid4())
    await sink.flush_once()
    assert store.writes == []


async def test_write_failure_is_counted_and_never_reaches_the_caller() -> None:
    """验证写入失败被计入丢弃统计且不向调用方抛出。"""
    store = RecordingStore(failures=1)
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    sink.sink_for(uuid4())("temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    assert sink.dropped == 1


async def test_stop_flushes_the_tail_frame() -> None:
    """验证停止快照接收器时会刷出尾帧读数。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=10_000, ttl_s=60)
    source_id = uuid4()
    await sink.start()
    sink.sink_for(source_id)("temp", 9.0, TS_MS, "good")
    await sink.stop()
    assert store.writes[-1][0] == source_id


async def test_a_source_with_no_new_readings_keeps_its_snapshot_alive() -> None:
    """验证无新读数的数据源在后续刷新时会对快照续期。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    source_id = uuid4()
    sink.sink_for(source_id)("temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    await sink.flush_once()
    assert store.touched == [(source_id,)]


async def test_a_source_that_just_wrote_is_not_touched_again() -> None:
    """验证刚完成写入的数据源不会在同一拍重复续期。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    sink.sink_for(uuid4())("temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    assert store.touched == []


async def test_a_keepalive_failure_of_any_kind_never_kills_the_flush() -> None:
    """验证续期失败不会中断同拍其他数据源的写入。"""
    store = RecordingStore(touch_failures=1)
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    first, second = uuid4(), uuid4()
    sink.sink_for(first)
    sink.sink_for(second)("temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    assert [source_id for source_id, _ in store.writes] == [second]


async def test_a_source_that_left_the_plan_loses_its_snapshot(
    build_plan: Any, build_plan_view: Any
) -> None:
    """验证移出计划的数据源会删除快照且不再写入。

    Args: build_plan, build_plan_view。
    """
    store = RecordingStore()
    gone = uuid4()
    sink = SnapshotSink(
        store=store,
        interval_ms=50,
        ttl_s=60,
        plan=build_plan_view(build_plan()),
    )
    sink.sink_for(gone)("temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    assert store.dropped == [gone]
    assert store.writes == []


async def test_a_source_still_in_the_plan_keeps_its_snapshot(
    build_plan: Any, build_plan_view: Any
) -> None:
    """验证仍在计划内的数据源保留并正常写入快照。

    Args: build_plan, build_plan_view。
    """
    store = RecordingStore()
    plan = build_plan()
    sink = SnapshotSink(
        store=store, interval_ms=50, ttl_s=60, plan=build_plan_view(plan)
    )
    source_id = plan.sources[0].source_id
    sink.sink_for(source_id)("outlet_temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    assert store.dropped == []
    assert [written for written, _ in store.writes] == [source_id]


async def test_without_a_plan_the_snapshot_is_left_to_expire(
    build_plan_view: Any,
) -> None:
    """验证无可用计划时既不主动删除也不续期快照。Args: build_plan_view。"""
    store = RecordingStore()
    sink = SnapshotSink(
        store=store, interval_ms=50, ttl_s=60, plan=build_plan_view()
    )
    source_id = uuid4()
    sink.sink_for(source_id)("temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    await sink.flush_once()
    assert store.dropped == []
    assert [written for written, _ in store.writes] == [source_id]
    assert store.touched == []


async def test_a_standby_leaves_snapshot_maintenance_to_the_leader(
    build_plan: Any, build_plan_view: Any
) -> None:
    """验证非主节点不执行快照续期与删除并在接主后恢复维护。

    Args: build_plan, build_plan_view。
    """
    store = RecordingStore()
    plan = build_plan()
    view = build_plan_view(plan)
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60, plan=view)
    source_id = plan.sources[0].source_id
    liveness = Liveness(source_id)
    sink.bind_liveness(liveness)
    sink.sink_for(source_id)("outlet_temp", 1.0, TS_MS, "good")
    await sink.flush_once()

    liveness.is_leader = False
    await sink.flush_once()
    view.replace(build_plan(version="v2", sources=()))
    await sink.flush_once()
    assert store.touched == []
    assert store.dropped == []

    liveness.is_leader = True
    await sink.flush_once()
    assert store.dropped == [source_id]


async def test_field_cleanup_retries_until_succeeded_and_after_takeover(
    build_plan: Any, build_plan_view: Any
) -> None:
    """验证字段收敛在失败后重试并在主备切换后重新执行。

    Args: build_plan, build_plan_view。
    """
    store = RecordingStore()
    store.retain_failures = 1
    plan = build_plan()
    view = build_plan_view(plan)
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60, plan=view)
    source_id = plan.sources[0].source_id
    liveness = Liveness(source_id)
    sink.bind_liveness(liveness)
    sink.sink_for(source_id)

    await sink.flush_once()
    await sink.flush_once()
    view.replace(build_plan(version="v2"))
    await sink.flush_once()
    assert store.reconciled == [(source_id, frozenset({"outlet_temp"}))] * 2

    liveness.is_leader = False
    await sink.flush_once()
    liveness.is_leader = True
    await sink.flush_once()
    assert store.reconciled == [(source_id, frozenset({"outlet_temp"}))] * 3


async def test_a_disconnected_sources_snapshot_can_expire() -> None:
    """验证离线数据源不会继续获得快照续期。"""
    store = RecordingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    online, disconnected = uuid4(), uuid4()
    liveness = Liveness(online, disconnected)
    sink.bind_liveness(liveness)
    sink.sink_for(online)("temp", 1.0, TS_MS, "good")
    sink.sink_for(disconnected)("temp", 2.0, TS_MS, "good")
    await sink.flush_once()

    liveness.online.remove(disconnected)
    await sink.flush_once()
    assert store.touched == [(online,)]

    liveness.online.clear()
    await sink.flush_once()
    assert store.touched == [(online,)]


async def test_a_drop_never_lands_while_a_write_is_in_flight(
    build_plan: Any, build_plan_view: Any
) -> None:
    """验证快照删除不会抢先落在在途写入之前。

    Args: build_plan, build_plan_view。
    """
    store = BlockingStore()
    plan = build_plan()
    view = build_plan_view(plan)
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60, plan=view)
    sink.sink_for(plan.sources[0].source_id)("outlet_temp", 1.0, TS_MS, "good")
    writing = asyncio.create_task(sink.flush_once())
    await asyncio.wait_for(store.entered.wait(), timeout=WAIT_S)
    view.replace(build_plan(version="v2", sources=()))
    pruning = asyncio.create_task(sink.flush_once())
    store.released.set()
    await asyncio.gather(writing, pruning)
    assert store.order == ["write", "drop"]


@pytest.mark.parametrize(
    "drop_error",
    [DependencyUnavailable("缓存服务暂时不可用"), OSError("连接被重置")],
    ids=["app-error", "not-an-app-error"],
)
async def test_a_snapshot_that_cannot_be_dropped_never_kills_the_flush(
    drop_error: Exception, build_plan: Any, build_plan_view: Any
) -> None:
    """验证删除快照失败不会中断刷新流程。

    Args: drop_error, build_plan, build_plan_view。
    """
    store = RecordingStore(drop_failures=1, drop_error=drop_error)
    sink = SnapshotSink(
        store=store,
        interval_ms=50,
        ttl_s=60,
        plan=build_plan_view(build_plan()),
    )
    sink.sink_for(uuid4())("temp", 1.0, TS_MS, "good")
    await sink.flush_once()
    assert store.dropped == []


async def test_a_write_failure_of_any_kind_is_counted_and_keeps_the_loop() -> (
    None
):
    """验证非领域写入异常被计入丢弃且后台刷新循环持续运行。"""
    store = ExplodingStore()
    sink = SnapshotSink(store=store, interval_ms=50, ttl_s=60)
    source_id = uuid4()
    await sink.start()
    try:
        sink.sink_for(source_id)("temp", 1.0, TS_MS, "good")
        await asyncio.wait_for(store.exploded.wait(), timeout=WAIT_S)
        sink.sink_for(source_id)("temp", 2.0, TS_MS + 1, "good")
        await asyncio.wait_for(store.settled.wait(), timeout=WAIT_S)
    finally:
        await sink.stop()
    assert sink.dropped == 1
    assert [
        json.loads(fields["temp"])["value"] for _, fields in store.writes
    ] == [2.0]


@pytest.mark.parametrize("interval_ms", [0, 1], ids=["zero", "one"])
def test_flush_interval_never_goes_below_the_floor(interval_ms: int) -> None:
    """验证刷新周期不会低于最小下限。Args: interval_ms。"""
    sink = SnapshotSink(
        store=RecordingStore(), interval_ms=interval_ms, ttl_s=60
    )
    assert sink._interval_s_now() == 0.05


async def test_redis_snapshot_store_drop_and_retain_pass_source_id() -> None:
    """验证删除与裁剪字段向脚本传入数据源标识以推进版本号。"""

    class _FakePipeline:
        """记录 Lua execute_command 调用参数的假管线。"""

        def __init__(self, calls: list[tuple[object, ...]]) -> None:
            """初始化调用记录列表。Args: calls。"""
            self.calls = calls

        def execute_command(self, *args: object) -> None:
            """记录管线命令参数。Args: args。"""
            self.calls.append(args)

        async def execute(self) -> list[int]:
            """返回脚本执行成功标记。"""
            return [1]

    class _FakeRedis:
        """模拟 hscan 与管线的异步 Redis 替身。"""

        def __init__(self) -> None:
            """初始化命令参数记录表。"""
            self.calls: list[tuple[object, ...]] = []
            self.transactions: list[object] = []

        def pipeline(self, **kwargs: object) -> _FakePipeline:
            """构造假管线并记录事务开关参数。Args: kwargs。"""
            self.transactions.append(kwargs.get("transaction"))
            return _FakePipeline(self.calls)

        async def hscan(
            self, _key: str, *, cursor: int, count: int
        ) -> tuple[int, dict[str, str]]:
            """返回包含一个已停采字段的模拟哈希扫描结果。

            Args: _key, cursor, count。
            """
            del cursor, count
            return 0, {"keep": "1", "drop_me": "2"}

    class _FakeLease:
        """提供固定租约键与令牌的测试替身。"""

        key = "collect:lease"
        token = "lease-1"

    store = RedisSnapshotStore(
        url="redis://unused:6379/0",
        lease=_FakeLease(),  # type: ignore[arg-type]  # 测试替身
    )
    fake = _FakeRedis()
    store._client = fake  # type: ignore[assignment]  # 测试注入
    source_id = uuid4()

    await store.write_many(
        {source_id: {"keep": '{"value":1}'}}, ttl_s=30, lease_token="lease-1"
    )
    await store.touch([source_id], ttl_s=30, lease_token="lease-1")
    await store.drop(source_id, lease_token="lease-1")
    await store.retain_fields(
        source_id, frozenset({"keep"}), lease_token="lease-1"
    )
    assert fake.transactions == [None, None, False, False]
    assert len(fake.calls) == 4
    assert fake.calls[2][2] == 4
    assert fake.calls[2][7:] == ("lease-1", str(source_id), "DEL")
    assert fake.calls[3][7:] == ("lease-1", str(source_id), "HDEL", "drop_me")

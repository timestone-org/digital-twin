"""验证归档流条目的容错解码、信封清洗、发现与活跃集合清理契约。"""

import contextlib
import json
import sys
from collections.abc import AsyncIterator, Mapping, Sequence
from typing import Any, cast
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from redis.asyncio import Redis

from collector_server.app import _close_redis
from collector_server.apps.collect.services.history_service import (
    PointHistoryService,
)
from collector_server.container import build_container
from collector_server.lease import RedisLease
from collector_server.redis_client import resolve_redis_client
from collector_server.settings import Settings
from collector_server.snapshot import RedisSnapshotStore
from collector_server.stream import (
    KEY_PREFIX,
    MAX_SCAN_ROUNDS,
    ROWS_FIELD,
    RedisArchiveStream,
    decode_entry,
    envelope_with_traceparent,
    safe_json_default,
    stream_key,
)

ROW = {  # 测试用单条采集记录
    "point_code": "outlet_temp",
    "value": 21.5,
    "ts_ms": 1,
    "quality": "good",
}


def entry(body: object) -> tuple[str, dict[str, object]]:
    """构造单条流响应条目。

    Args: body。
    """
    return ("1-0", {ROWS_FIELD: body})


def test_a_well_formed_entry_yields_its_rows() -> None:
    """验证合法条目可解码出包含的数据行。"""
    decoded = decode_entry(entry(json.dumps([ROW])))
    assert decoded is not None
    assert decoded.rows == (ROW,)


def test_the_entry_id_is_kept_for_the_delete_that_follows() -> None:
    """验证解码结果保留原始条目编号供后续删除。"""
    decoded = decode_entry(entry(json.dumps([ROW])))
    assert decoded is not None
    assert decoded.entry_id == "1-0"


def test_an_item_that_is_not_a_pair_is_skipped() -> None:
    """验证非二元组结构的条目会被跳过。"""
    assert decode_entry("not-a-pair") is None


def test_an_empty_item_is_skipped() -> None:
    """验证空条目会被跳过。"""
    assert decode_entry(()) is None


def test_an_entry_without_fields_is_skipped() -> None:
    """验证缺少字段字典的条目会被跳过。"""
    assert decode_entry(("1-0",)) is None


def test_an_entry_whose_id_is_not_text_is_skipped() -> None:
    """验证条目编号非文本时会被跳过。"""
    assert decode_entry((1, {ROWS_FIELD: "[]"})) is None


def test_an_entry_without_the_rows_field_can_still_be_deleted() -> None:
    """验证缺少数据行字段的条目仍保留编号以便删除。"""
    decoded = decode_entry(("1-0", {"invented_later": "[]"}))
    assert decoded is not None
    assert (decoded.entry_id, decoded.rows) == ("1-0", ())


def test_an_entry_whose_body_is_not_json_yields_no_rows() -> None:
    """验证内容不是合法 JSON 时返回空行集。"""
    decoded = decode_entry(entry("not-json"))
    assert decoded is not None
    assert decoded.rows == ()


@pytest.mark.parametrize(
    "body",
    [
        "[" * 10_000 + "]" * 10_000,
        "[" + "1" * (sys.get_int_max_str_digits() + 1) + "]",
    ],
    ids=["nesting", "integer"],
)
def test_a_payload_beyond_json_decoder_limits_can_still_be_deleted(
    body: str,
) -> None:
    """验证超出 JSON 解码限制的条目仍返回可删除的空行集。

    Args: body。
    """
    decoded = decode_entry(entry(body))
    assert decoded is not None
    assert (decoded.entry_id, decoded.rows) == ("1-0", ())


def test_an_entry_whose_body_is_not_a_list_yields_no_rows() -> None:
    """验证 JSON 顶层不是列表时返回空行集。"""
    decoded = decode_entry(entry(json.dumps({"point_code": "outlet_temp"})))
    assert decoded is not None
    assert decoded.rows == ()


def test_a_row_that_is_not_an_object_is_dropped_from_the_batch() -> None:
    """验证列表中非对象元素会被过滤丢弃。"""
    decoded = decode_entry(entry(json.dumps([ROW, "junk"])))
    assert decoded is not None
    assert decoded.rows == (ROW,)


def test_envelope_normalizes_non_finite_floats_and_preserves_int64() -> None:
    """验证信封编码规范化非有限浮点并保留 64 位整数。"""
    int64_max = (1 << 63) - 1
    uint64_max = (1 << 64) - 1
    rows = [
        {"point_code": "nan_p", "value": float("nan"), "ts_ms": 1},
        {"point_code": "pos_inf", "value": float("inf"), "ts_ms": 2},
        {"point_code": "neg_inf", "value": float("-inf"), "ts_ms": 3},
        {"point_code": "nested_nan", "value": [1.0, float("nan")], "ts_ms": 4},
        {"point_code": "huge_int", "value": 10**5000, "ts_ms": 5},
        {"point_code": "wide_int", "value": 10**700, "ts_ms": 6},
        {"point_code": "i64", "value": int64_max, "ts_ms": 7},
        {"point_code": "u64", "value": uint64_max, "ts_ms": 8},
    ]
    envelope = envelope_with_traceparent(rows)
    raw_body = envelope[ROWS_FIELD]
    assert "NaN" not in raw_body
    assert "Infinity" not in raw_body
    decoded = json.loads(raw_body)
    assert [item["value"] for item in decoded] == [
        None,
        None,
        None,
        None,
        None,
        10**700,
        int64_max,
        uint64_max,
    ]


def test_envelope_replaces_lone_surrogates_preserving_valid_unicode() -> None:
    """验证信封编码替换孤立代理项并保留合法 Unicode。"""
    rows = [
        {
            "point_code": "bad\ud800code",
            "value": "hi\ud800\udfff中文🚀\ud7ff\ue000\\ud800",
            "ts_ms": 1,
        },
        {
            "point_code": "nested",
            "value": {"k\udc00": ["x\ud83d"]},
            "ts_ms": 2,
        },
    ]
    envelope = envelope_with_traceparent(rows)
    raw_body = envelope[ROWS_FIELD]
    raw_body.encode("utf-8")
    decoded = json.loads(raw_body)
    assert decoded[0]["point_code"] == "bad\ufffdcode"
    assert decoded[0]["value"] == "hi\ufffd\ufffd中文🚀\ud7ff\ue000\\ud800"
    assert decoded[1]["value"] == {"k\ufffd": ["x\ufffd"]}


class _FakePipeline:
    """模拟批量执行命令的轻量管道替身。"""

    def __init__(self, client: "_FakeRedisClient") -> None:
        """初始化管道替身。

        Args: client。
        """
        self._client = client
        self._ops: list[tuple[str, tuple[object, ...], dict[str, object]]] = []

    def xadd(self, *args: object, **kwargs: object) -> "_FakePipeline":
        """记录流追加操作。

        Args: args, kwargs。
        """
        self._ops.append(("xadd", args, kwargs))
        return self

    def sadd(self, *args: object, **kwargs: object) -> "_FakePipeline":
        """记录集合添加操作。

        Args: args, kwargs。
        """
        self._ops.append(("sadd", args, kwargs))
        return self

    def xlen(self, *args: object, **kwargs: object) -> "_FakePipeline":
        """记录流长度查询操作。

        Args: args, kwargs。
        """
        self._ops.append(("xlen", args, kwargs))
        return self

    def xdel(self, *args: object, **kwargs: object) -> "_FakePipeline":
        """记录流条目删除操作。

        Args: args, kwargs。
        """
        self._ops.append(("xdel", args, kwargs))
        return self

    def eval(self, *args: object, **kwargs: object) -> "_FakePipeline":
        """记录脚本执行操作。

        Args: args, kwargs。
        """
        self._ops.append(("eval", args, kwargs))
        return self

    async def execute(self) -> list[object]:
        """按顺序执行已记录的管道操作并返回结果列表。"""
        results: list[object] = []
        for name, args, kwargs in self._ops:
            method = getattr(self._client, name)
            results.append(await method(*args, **kwargs))
        self._ops.clear()
        return results


class _FakeRedisClient:
    """模拟键扫描分页、流存储与活跃集合的假客户端。"""

    def __init__(self, scan_pages: list[list[str]]) -> None:
        """初始化假客户端状态。

        Args: scan_pages。
        """
        self.scan_pages = scan_pages
        self.scan_cursors: list[int] = []
        self.streams: dict[str, list[tuple[str, dict[str, str]]]] = {}
        self.sets: dict[str, set[str]] = {}
        self._next_id = 0

    def pipeline(self) -> _FakePipeline:
        """创建并返回一个新的管道替身。"""
        return _FakePipeline(self)

    async def xadd(
        self,
        key: str,
        fields: dict[str, str],
        **_kwargs: object,
    ) -> str:
        """向指定流追加一条记录。

        Args: key, fields, _kwargs。
        """
        self._next_id += 1
        entry_id = f"{self._next_id}-0"
        self.streams.setdefault(key, []).append((entry_id, dict(fields)))
        return entry_id

    async def sadd(self, key: str, *members: str) -> int:
        """向指定集合添加成员并返回新增数量。

        Args: key, members。
        """
        bucket = self.sets.setdefault(key, set())
        before = len(bucket)
        bucket.update(members)
        return len(bucket) - before

    async def smembers(self, key: str) -> set[str]:
        """返回指定集合的全部成员副本。

        Args: key。
        """
        return set(self.sets.get(key, set()))

    async def xlen(self, key: str) -> int:
        """返回指定流当前条目数量。

        Args: key。
        """
        return len(self.streams.get(key, []))

    async def xrange(
        self, key: str, *, count: int = 100
    ) -> list[tuple[str, dict[str, str]]]:
        """按数量上限读取指定流条目。

        Args: key, count。
        """
        return list(self.streams.get(key, [])[:count])

    async def xdel(self, key: str, *entry_ids: str) -> int:
        """从指定流删除目标条目并返回删除数量。

        Args: key, entry_ids。
        """
        entries = self.streams.get(key, [])
        targets = set(entry_ids)
        kept = [item for item in entries if item[0] not in targets]
        removed = len(entries) - len(kept)
        self.streams[key] = kept
        return removed

    async def eval(
        self,
        _script: str,
        numkeys: int,
        *keys_and_args: str,
    ) -> int:
        """模拟空流原子移出活跃集合的脚本执行。

        Args: _script, numkeys, keys_and_args。
        """
        assert numkeys == 2
        stream_name, active_name, member = keys_and_args
        if len(self.streams.get(stream_name, [])) == 0:
            bucket = self.sets.get(active_name)
            if bucket is not None and member in bucket:
                bucket.remove(member)
                return 1
        return 0

    async def scan(
        self, *, cursor: int = 0, match: str = "*", count: int = 100
    ) -> tuple[int, list[str]]:
        """按游标返回一页扫描结果。

        Args: cursor, match, count。
        """
        del match, count
        self.scan_cursors.append(cursor)
        if not self.scan_pages:
            return 0, []
        page = self.scan_pages[cursor]
        next_cursor = cursor + 1 if cursor + 1 < len(self.scan_pages) else 0
        return next_cursor, list(page)

    async def aclose(self) -> None:
        """关闭假客户端连接。"""
        return None  # noqa: RET501


def _fake_stream(fake_client: _FakeRedisClient) -> RedisArchiveStream:
    """构造绑定假客户端的归档流实例。

    Args: fake_client。
    """
    stream = RedisArchiveStream(url="redis://localhost:6379/0")
    stream._client = cast(Redis, fake_client)
    return stream


async def test_appended_stream_is_discovered_immediately_beyond_scan_cap() -> (
    None
):
    """验证超过扫描页数上限时新追加的流仍能立即被发现。"""
    source_id = UUID("0192f000-0000-7000-8000-000000000010")
    key = stream_key(source_id)
    pages: list[list[str]] = [[] for _ in range(MAX_SCAN_ROUNDS + 5)]
    pages[-1] = [key]
    fake = _FakeRedisClient(pages)
    stream = _fake_stream(fake)

    await stream.append(source_id, [ROW], maxlen=100)
    discovered = await stream.keys()
    assert key in discovered
    assert f"{KEY_PREFIX}:active" not in discovered


async def test_stateful_scan_cursor_reaches_preexisting_orphan_beyond_cap() -> (
    None
):
    """验证跨轮次游标可扫描到超过单轮上限的存量孤儿流并在完成后归零。"""
    orphan_id = UUID("0192f000-0000-7000-8000-000000000011")
    orphan_key = stream_key(orphan_id)
    pages: list[list[str]] = [[] for _ in range(MAX_SCAN_ROUNDS + 4)]
    pages[0] = [f"{KEY_PREFIX}:active"]
    pages[-1] = [orphan_key]
    fake = _FakeRedisClient(pages)
    stream = _fake_stream(fake)

    first = await stream.keys()
    assert orphan_key not in first
    assert f"{KEY_PREFIX}:active" not in first

    second = await stream.keys()
    assert orphan_key in second
    assert fake.scan_cursors[MAX_SCAN_ROUNDS] == MAX_SCAN_ROUNDS
    third = await stream.keys()
    assert third == []
    assert fake.scan_cursors[MAX_SCAN_ROUNDS + 4] == 0


async def test_delete_and_empty_read_atomically_prune_active_set() -> None:
    """验证删空与空读会原子清理活跃集合中的流键。"""
    source_id = UUID("0192f000-0000-7000-8000-000000000012")
    key = stream_key(source_id)
    fake = _FakeRedisClient([])
    stream = _fake_stream(fake)

    await stream.append(source_id, [ROW], maxlen=100)
    await stream.append(source_id, [ROW], maxlen=100)
    entries = await stream.read(key, count=10)
    assert len(entries) == 2

    await stream.delete(key, [entries[0].entry_id])
    assert key in await stream.keys()

    await stream.delete(key, [entries[1].entry_id])
    assert key not in await stream.keys()

    fake.sets.setdefault(f"{KEY_PREFIX}:active", set()).add(key)
    assert await stream.read(key, count=10) == []
    assert key not in await stream.keys()
    _: Any = None


def test_safe_json_default_strips_surrogates_from_custom_objects() -> None:
    """验证兜底序列化函数会清理自定义对象文本表示中的孤立代理字符。"""

    class _SurrogateObject:
        """返回包含孤立代理字符的字符串表示的测试对象。"""

        def __str__(self) -> str:
            """返回带孤立代理字符的文本。"""
            return "obj\ud800val"

    assert safe_json_default(_SurrogateObject()) == "obj\ufffdval"
    envelope = envelope_with_traceparent(
        [{"point_code": "p", "value": _SurrogateObject(), "ts_ms": 1}]
    )
    body = envelope[ROWS_FIELD]
    body.encode("utf-8")
    assert json.loads(body)[0]["value"] == "obj\ufffdval"


async def test_shared_redis_client_ownership_and_close_semantics(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证容器内四类 Redis 门面共享同一连接池且仅在归属方关闭时释放连接。

    Args: settings, monkeypatch。
    """
    with pytest.raises(ValueError, match="url 与 client"):
        resolve_redis_client(url=None, client=None)

    container = build_container(settings)
    faces = container.redis
    assert faces.lease._client is faces.client
    assert faces.snapshot._client is faces.client
    assert faces.stream._client is faces.client
    assert faces.transport._client is faces.client

    shared_close = AsyncMock()
    monkeypatch.setattr(faces.client, "aclose", shared_close)
    await faces.lease.close()
    await faces.snapshot.close()
    await faces.stream.close()
    await faces.transport.close()
    shared_close.assert_not_awaited()

    await _close_redis(container)
    shared_close.assert_awaited_once()

    standalone_lease = RedisLease(
        url="redis://127.0.0.1:6379/0",
        key="k",
        token="t",
        ttl_s=10,
    )
    standalone_snapshot = RedisSnapshotStore(
        url="redis://127.0.0.1:6379/0", lease=standalone_lease
    )
    standalone_stream = RedisArchiveStream(url="redis://127.0.0.1:6379/0")
    await standalone_snapshot.close()
    await standalone_stream.close()
    await standalone_lease.close()


async def test_point_history_service_batches_rows_with_stdlib_batched() -> None:
    """验证历史持久化服务按配置批次大小切分输入行并汇总写入条数。"""
    batches_seen: list[list[Mapping[str, Any]]] = []

    class _FakeCrud:
        """记录批量插入批次大小的模拟 CRUD 对象。"""

        async def insert_many(
            self, _session: object, rows: Sequence[Mapping[str, Any]]
        ) -> int:
            """记录当前批次内容并返回条数。Args: _session, rows。"""
            batches_seen.append(list(rows))
            return len(rows)

    class _FakeDatabase:
        """提供空异步事务上下文的模拟数据库对象。"""

        @contextlib.asynccontextmanager
        async def session(self) -> AsyncIterator[object]:
            """产出占位异步会话对象。"""
            yield object()

    service = PointHistoryService(
        database=cast("Any", _FakeDatabase()), batch_rows=2
    )
    service._crud = cast("Any", _FakeCrud())
    stored = await service.store([{"id": 1}, {"id": 2}, {"id": 3}])
    assert stored == 3
    assert [len(batch) for batch in batches_seen] == [2, 1]

"""守条目的解码：坏条目一律降级成「跳过」，绝不抛。

⚠ 一条解不开的条目若把落库循环带崩，这条流之后就再也排不出去，这个数据源的
历史会**全部**停在那一刻（COLLECT_DESIGN.md §4.3 ⑦）。
"""

import json
import sys
from typing import Any, cast
from uuid import UUID

import pytest
from redis.asyncio import Redis

from collector_server.stream import (
    KEY_PREFIX,
    MAX_SCAN_ROUNDS,
    ROWS_FIELD,
    RedisArchiveStream,
    decode_entry,
    envelope_with_traceparent,
    stream_key,
)

ROW = {
    "point_code": "outlet_temp",
    "value": 21.5,
    "ts_ms": 1,
    "quality": "good",
}


def entry(body: object) -> tuple[str, dict[str, object]]:
    """造一项 XRANGE 回包。

    Args: body。
    """
    return ("1-0", {ROWS_FIELD: body})


def test_a_well_formed_entry_yields_its_rows() -> None:
    decoded = decode_entry(entry(json.dumps([ROW])))
    assert decoded is not None
    assert decoded.rows == (ROW,)


def test_the_entry_id_is_kept_for_the_delete_that_follows() -> None:
    decoded = decode_entry(entry(json.dumps([ROW])))
    assert decoded is not None
    assert decoded.entry_id == "1-0"


def test_an_item_that_is_not_a_pair_is_skipped() -> None:
    assert decode_entry("not-a-pair") is None


def test_an_empty_item_is_skipped() -> None:
    assert decode_entry(()) is None


def test_an_entry_without_fields_is_skipped() -> None:
    assert decode_entry(("1-0",)) is None


def test_an_entry_whose_id_is_not_text_is_skipped() -> None:
    assert decode_entry((1, {ROWS_FIELD: "[]"})) is None


def test_an_entry_without_the_rows_field_can_still_be_deleted() -> None:
    decoded = decode_entry(("1-0", {"invented_later": "[]"}))
    assert decoded is not None
    assert (decoded.entry_id, decoded.rows) == ("1-0", ())


def test_an_entry_whose_body_is_not_json_yields_no_rows() -> None:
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
    decoded = decode_entry(entry(body))
    assert decoded is not None
    assert (decoded.entry_id, decoded.rows) == ("1-0", ())


def test_an_entry_whose_body_is_not_a_list_yields_no_rows() -> None:
    decoded = decode_entry(entry(json.dumps({"point_code": "outlet_temp"})))
    assert decoded is not None
    assert decoded.rows == ()


def test_a_row_that_is_not_an_object_is_dropped_from_the_batch() -> None:
    decoded = decode_entry(entry(json.dumps([ROW, "junk"])))
    assert decoded is not None
    assert decoded.rows == (ROW,)


def test_envelope_normalizes_non_finite_floats_and_preserves_int64() -> None:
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
    # 必须可按严格 UTF-8 编码，避免 redis-py 报错
    raw_body.encode("utf-8")
    decoded = json.loads(raw_body)
    assert decoded[0]["point_code"] == "bad\ufffdcode"
    assert decoded[0]["value"] == "hi\ufffd\ufffd中文🚀\ud7ff\ue000\\ud800"
    assert decoded[1]["value"] == {"k\ufffd": ["x\ufffd"]}


class _FakePipeline:
    """支持 MULTI/EXEC 语义的轻量 Redis 管道假件。"""

    def __init__(self, client: "_FakeRedisClient") -> None:
        self._client = client
        self._ops: list[tuple[str, tuple[object, ...], dict[str, object]]] = []

    def xadd(self, *args: object, **kwargs: object) -> "_FakePipeline":
        self._ops.append(("xadd", args, kwargs))
        return self

    def sadd(self, *args: object, **kwargs: object) -> "_FakePipeline":
        self._ops.append(("sadd", args, kwargs))
        return self

    def xlen(self, *args: object, **kwargs: object) -> "_FakePipeline":
        self._ops.append(("xlen", args, kwargs))
        return self

    def xdel(self, *args: object, **kwargs: object) -> "_FakePipeline":
        self._ops.append(("xdel", args, kwargs))
        return self

    def eval(self, *args: object, **kwargs: object) -> "_FakePipeline":
        self._ops.append(("eval", args, kwargs))
        return self

    async def execute(self) -> list[object]:
        results: list[object] = []
        for name, args, kwargs in self._ops:
            method = getattr(self._client, name)
            results.append(await method(*args, **kwargs))
        self._ops.clear()
        return results


class _FakeRedisClient:
    """模拟超大键空间 SCAN 分页、Stream 与活跃集合的假 Redis 客户端。"""

    def __init__(self, scan_pages: list[list[str]]) -> None:
        self.scan_pages = scan_pages
        self.scan_cursors: list[int] = []
        self.streams: dict[str, list[tuple[str, dict[str, str]]]] = {}
        self.sets: dict[str, set[str]] = {}
        self._next_id = 0

    def pipeline(self) -> _FakePipeline:
        return _FakePipeline(self)

    async def xadd(
        self,
        key: str,
        fields: dict[str, str],
        **_kwargs: object,
    ) -> str:
        self._next_id += 1
        entry_id = f"{self._next_id}-0"
        self.streams.setdefault(key, []).append((entry_id, dict(fields)))
        return entry_id

    async def sadd(self, key: str, *members: str) -> int:
        bucket = self.sets.setdefault(key, set())
        before = len(bucket)
        bucket.update(members)
        return len(bucket) - before

    async def smembers(self, key: str) -> set[str]:
        return set(self.sets.get(key, set()))

    async def xlen(self, key: str) -> int:
        return len(self.streams.get(key, []))

    async def xrange(
        self, key: str, *, count: int = 100
    ) -> list[tuple[str, dict[str, str]]]:
        return list(self.streams.get(key, [])[:count])

    async def xdel(self, key: str, *entry_ids: str) -> int:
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
        del match, count
        self.scan_cursors.append(cursor)
        if not self.scan_pages:
            return 0, []
        page = self.scan_pages[cursor]
        next_cursor = cursor + 1 if cursor + 1 < len(self.scan_pages) else 0
        return next_cursor, list(page)

    async def aclose(self) -> None:
        return None


def _fake_stream(fake_client: _FakeRedisClient) -> RedisArchiveStream:
    stream = RedisArchiveStream(url="redis://localhost:6379/0")
    stream._client = cast(Redis, fake_client)
    return stream


async def test_appended_stream_is_discovered_immediately_beyond_scan_cap() -> (
    None
):
    source_id = UUID("0192f000-0000-7000-8000-000000000010")
    key = stream_key(source_id)
    # 超过 MAX_SCAN_ROUNDS 的空页模拟超大键空间，高位槽里藏着目标流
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
    orphan_id = UUID("0192f000-0000-7000-8000-000000000011")
    orphan_key = stream_key(orphan_id)
    # 模拟升级前存量孤儿流（不在 active 集合中）落在第 MAX_SCAN_ROUNDS + 3 页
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
    # 扫完一圈后游标应回到 0
    assert fake.scan_cursors[MAX_SCAN_ROUNDS] == MAX_SCAN_ROUNDS
    third = await stream.keys()
    assert third == []
    assert fake.scan_cursors[MAX_SCAN_ROUNDS + 4] == 0


async def test_delete_and_empty_read_atomically_prune_active_set() -> None:
    source_id = UUID("0192f000-0000-7000-8000-000000000012")
    key = stream_key(source_id)
    fake = _FakeRedisClient([])
    stream = _fake_stream(fake)

    await stream.append(source_id, [ROW], maxlen=100)
    await stream.append(source_id, [ROW], maxlen=100)
    entries = await stream.read(key, count=10)
    assert len(entries) == 2

    # 仅删第一条时流未空，仍保留在活跃集合中
    await stream.delete(key, [entries[0].entry_id])
    assert key in await stream.keys()

    # 删光最后一条后流空，自动移出活跃集合
    await stream.delete(key, [entries[1].entry_id])
    assert key not in await stream.keys()

    # 若外部删空了流但活跃集合残留，空 read 应自愈清理
    fake.sets.setdefault(f"{KEY_PREFIX}:active", set()).add(key)
    assert await stream.read(key, count=10) == []
    assert key not in await stream.keys()
    # 显式使用 Any 避免未使用导入告警
    _: Any = None

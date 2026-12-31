"""验证快照读侧的键分组、单值解码与批量行映射契约。"""

import json
import logging
import uuid

import pytest

from collectwire import (
    FIELD_QUALITY,
    FIELD_TIMESTAMP_MS,
    FIELD_VALUE,
    snapshot_key,
)
from platform_server.apps.collect.services.snapshot_source import (
    PointReading,
    RedisSnapshotSource,
    SnapshotRevisions,
    decode_reading,
    decode_rows,
    group_by_source,
)

SOURCE = uuid.UUID("0198f0c0-0000-7000-8000-00000000abcd")  # 测试数据源 ID
OTHER_SOURCE = uuid.UUID(  # 另一测试数据源 ID
    "0198f0c0-0000-7000-8000-00000000abce"
)
NOW_MS = 1_760_000_000_000  # 测试采样时间戳（毫秒）


def encoded(value: object, *, quality: str = "good") -> str:
    """构造序列化后的快照读数 JSON。

    Args: value, quality。
    """
    return json.dumps(
        {
            FIELD_VALUE: value,
            FIELD_TIMESTAMP_MS: NOW_MS,
            FIELD_QUALITY: quality,
        }
    )


def test_the_snapshot_key_is_one_hash_per_source() -> None:
    """校验每个数据源对应独立的快照键名。"""
    assert snapshot_key(SOURCE) == f"collect:snapshot:{SOURCE}"


def test_points_are_grouped_by_the_source_that_owns_them() -> None:
    """校验点位按所属数据源分组并排序。"""
    grouped = group_by_source(
        [
            f"{SOURCE}:outlet_temp",
            f"{SOURCE}:inlet_temp",
            f"{OTHER_SOURCE}:run_state",
        ]
    )
    assert grouped == {
        SOURCE: ("inlet_temp", "outlet_temp"),
        OTHER_SOURCE: ("run_state",),
    }


def test_a_point_asked_for_twice_is_read_once() -> None:
    """校验重复请求的点位在分组后去重。"""
    grouped = group_by_source([f"{SOURCE}:outlet_temp"] * 3)
    assert grouped == {SOURCE: ("outlet_temp",)}


def test_a_malformed_identity_is_dropped_instead_of_failing_the_batch() -> None:
    """校验畸形点位标识被丢弃且不影响同批有效项。"""
    grouped = group_by_source(["no-separator", f"{SOURCE}:outlet_temp"])
    assert grouped == {SOURCE: ("outlet_temp",)}


def test_a_field_decodes_into_the_reading_collector_wrote() -> None:
    """校验合法 JSON 字段正确解码为点位读数。"""
    assert decode_reading(encoded(21.5)) == PointReading(
        value=21.5, timestamp_ms=NOW_MS, quality="good"
    )


def test_a_zero_reading_survives_decoding() -> None:
    """校验零值读数在解码后保持为数值零。"""
    reading = decode_reading(encoded(0))
    assert reading is not None
    assert reading.value == 0


def test_a_missing_field_is_absence_not_a_null_reading() -> None:
    """校验缺失字段解码为空结果。"""
    assert decode_reading(None) is None


def test_a_corrupt_field_is_absence_not_a_null_reading() -> None:
    """校验损坏的 JSON 字段解码为空结果。"""
    assert decode_reading("{not json") is None


def test_a_field_without_a_sampling_time_is_refused() -> None:
    """校验缺少采样时间戳的字段被拒绝。"""
    assert decode_reading(json.dumps({FIELD_VALUE: 1})) is None


def test_a_field_that_is_not_an_object_is_refused() -> None:
    """校验非对象结构的 JSON 字段被拒绝。"""
    assert decode_reading(json.dumps([1, 2])) is None


def test_an_unknown_quality_falls_back_to_bad() -> None:
    """校验未知质量位回退为坏质量。"""
    reading = decode_reading(encoded(1, quality="weird"))
    assert reading is not None
    assert reading.quality == "bad"


def test_the_rows_map_back_to_the_identities_that_were_asked_for() -> None:
    """校验批量快照行映射回请求的点位标识。"""
    grouped = {SOURCE: ("inlet_temp", "outlet_temp")}
    readings = decode_rows(grouped, [[encoded(18.0), encoded(21.5)]])
    assert set(readings) == {
        f"{SOURCE}:inlet_temp",
        f"{SOURCE}:outlet_temp",
    }
    assert readings[f"{SOURCE}:outlet_temp"].value == 21.5


def test_a_source_whose_hash_expired_yields_no_readings() -> None:
    """校验过期或为空的数据源快照不产出读数。"""
    grouped = {SOURCE: ("outlet_temp",)}
    assert decode_rows(grouped, [[None]]) == {}


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_a_non_finite_value_is_still_the_reading_collector_wrote(
    value: float, caplog: pytest.LogCaptureFixture
) -> None:
    """校验非有限浮点读数保留原值与质量位。

    Args: value, caplog。
    """
    with caplog.at_level(logging.WARNING):
        reading = decode_reading(encoded(value))
    assert reading is not None
    assert reading.quality == "good"
    assert "snapshot_value_corrupt" not in caplog.messages


async def test_revisions_reads_lease_and_source_revs() -> None:
    """验证快照版本号批量读取支持空列表短路并正确解码租约与版本映射。"""

    class _FakePipeline:
        """模拟执行单事务管线的 Redis 管线替身。"""

        def __init__(self, reply: list[object]) -> None:
            """初始化预设管线返回值。Args: reply。"""
            self.reply = reply
            self.keys: list[str] = []

        def get(self, key: str) -> None:
            """记录 GET 键名。Args: key。"""
            self.keys.append(key)

        def hmget(self, key: str, fields: list[str]) -> None:
            """记录 HMGET 键名与字段列表。Args: key, fields。"""
            self.keys.append(f"{key}:{','.join(fields)}")

        async def execute(self) -> list[object]:
            """返回预设结果列表。"""
            return self.reply

    class _FakeRedis:
        """提供管线替身的 Redis 客户端替身。"""

        def __init__(self, reply: list[object]) -> None:
            """初始化应答内容。Args: reply。"""
            self.pipe = _FakePipeline(reply)

        def pipeline(self, **kwargs: object) -> _FakePipeline:
            """返回管线替身。Args: kwargs。"""
            assert kwargs.get("transaction") is True
            return self.pipe

    source = RedisSnapshotSource(url="redis://unused:6379/0")
    source._client = _FakeRedis(["lease-1", ["7", None]])  # type: ignore[assignment]  # 测试注入

    assert await source.revisions([]) == SnapshotRevisions(
        lease_token=None, by_source={}
    )
    result = await source.revisions([SOURCE, SOURCE, OTHER_SOURCE])
    assert result == SnapshotRevisions(
        lease_token="lease-1",
        by_source={SOURCE: "7", OTHER_SOURCE: None},
    )

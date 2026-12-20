"""验证点位历史读侧在真实归档库上的查询、游标翻页、最新值与时间桶聚合契约。"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from integration.dataset_helpers import ArchiveWriter, Sample
from lib.web import CursorParams, decode_cursor
from platform_server.apps.collect.schemas import AggregateIn
from platform_server.apps.collect.services import (
    ReadOnlyHistorySource,
    history_service,
)

pytestmark = pytest.mark.requires_postgres

POINT_CODE = "outlet_temp"  # 测试点位编码
RANGE_START = datetime(2026, 8, 1, tzinfo=UTC)  # 测试时间窗起点
RANGE_END = datetime(2026, 8, 1, 1, tzinfo=UTC)  # 测试时间窗终点


def minute(index: int) -> datetime:
    """计算测试时间窗内第指定分钟的时刻。

    Args: index。
    """
    return RANGE_START + timedelta(minutes=index)


async def seed(archive: ArchiveWriter, count: int) -> str:
    """写入指定数量的逐分钟样本并返回点位键。

    Args: archive, count。
    """
    await archive.write(
        POINT_CODE,
        [Sample(ts=minute(i), value_num=float(i)) for i in range(count)],
    )
    return archive.node_key(POINT_CODE)


def query(node_key: str) -> history_service.HistoryQuery:
    """构造覆盖默认测试时间窗的历史查询条件。

    Args: node_key。
    """
    return history_service.build_query(
        node_keys=[node_key],
        range_start=RANGE_START,
        range_end=RANGE_END,
    )


async def test_a_seeded_window_reads_back_from_the_real_archive(
    history_source: ReadOnlyHistorySource, archive: ArchiveWriter
) -> None:
    """验证写入时间窗的样本能够完整读回。

    Args: history_source, archive。
    """
    node_key = await seed(archive, 5)
    page = await history_service.read_history(
        history_source, query=query(node_key), page=CursorParams(50, None)
    )
    assert [item.value for item in page.items] == [0.0, 1.0, 2.0, 3.0, 4.0]
    assert page.has_more is False


async def test_the_cursor_walks_the_window_without_repeats_or_gaps(
    history_source: ReadOnlyHistorySource, archive: ArchiveWriter
) -> None:
    """验证游标翻页遍历完整时间窗且无重复或遗漏。

    Args: history_source, archive。
    """
    node_key = await seed(archive, 5)
    seen: list[object] = []
    after: str | None = None
    for _ in range(3):
        page = await history_service.read_history(
            history_source,
            query=query(node_key),
            page=CursorParams(2, after),
        )
        seen.extend(item.value for item in page.items)
        if not page.has_more:
            break
        assert page.next is not None
        after = page.next
    assert seen == [0.0, 1.0, 2.0, 3.0, 4.0]


async def test_the_cursor_anchor_survives_a_sub_millisecond_moment(
    history_source: ReadOnlyHistorySource, archive: ArchiveWriter
) -> None:
    """验证游标锚点保留亚毫秒精度且不重复返回样本。

    Args: history_source, archive。
    """
    await archive.write(
        POINT_CODE,
        [
            Sample(ts=RANGE_START + timedelta(microseconds=1500), value_num=1),
            Sample(ts=RANGE_START + timedelta(seconds=1), value_num=2),
        ],
    )
    node_key = archive.node_key(POINT_CODE)
    first = await history_service.read_history(
        history_source, query=query(node_key), page=CursorParams(1, None)
    )
    assert first.next is not None
    assert decode_cursor(first.next)["ts"] == "2026-08-01T00:00:00.001500+00:00"
    second = await history_service.read_history(
        history_source,
        query=query(node_key),
        page=CursorParams(1, first.next),
    )
    assert [item.value for item in second.items] == [2.0]


async def test_latest_preserved_sample_is_independent_of_display_time(
    history_source: ReadOnlyHistorySource, archive: ArchiveWriter
) -> None:
    """验证最新归档记录返回最后写入样本并在缺失时返回空。

    Args: history_source, archive。
    """
    key = await seed(archive, 3)
    await archive.write(
        POINT_CODE,
        [Sample(ts=minute(9), value_text="false")],
    )
    found = await history_service.latest_record(history_source, key)
    assert found is not None
    assert found.node_key == key
    assert found.ts == minute(9)
    assert found.value is False
    assert found.quality == "good"
    assert (
        await history_service.latest_record(
            history_source, archive.node_key("empty")
        )
        is None
    )


async def test_buckets_come_back_from_the_real_time_bucket(
    history_source: ReadOnlyHistorySource, archive: ArchiveWriter
) -> None:
    """验证时间桶聚合返回准确的桶起点、样本数与均值。

    Args: history_source, archive。
    """
    node_key = await seed(archive, 40)
    result = await history_service.aggregate_history(
        history_source,
        payload=AggregateIn(
            node_keys=[node_key],
            range_start=RANGE_START,
            range_end=RANGE_END,
            interval="15m",
            aggregate="avg",
        ),
        default_timezone="UTC",
    )
    assert [item.bucket_start for item in result.items] == [
        RANGE_START,
        minute(15),
        minute(30),
    ]
    assert [item.sample_count for item in result.items] == [15, 15, 10]
    assert result.items[0].value == pytest.approx(7.0)


async def test_a_point_outside_the_asked_window_stays_out(
    history_source: ReadOnlyHistorySource, archive: ArchiveWriter
) -> None:
    """验证查询结果仅包含左闭右开时间窗内的样本。

    Args: history_source, archive。
    """
    await archive.write(
        POINT_CODE,
        [
            Sample(ts=RANGE_START - timedelta(minutes=1), value_num=-1),
            Sample(ts=minute(0), value_num=0),
            Sample(ts=RANGE_END, value_num=99),
        ],
    )
    page = await history_service.read_history(
        history_source,
        query=query(archive.node_key(POINT_CODE)),
        page=CursorParams(50, None),
    )
    assert [item.value for item in page.items] == [0.0]


async def test_an_unknown_point_reads_back_empty_rather_than_failing(
    history_source: ReadOnlyHistorySource,
) -> None:
    """验证查询不存在的点位返回空结果而非失败。

    Args: history_source。
    """
    node_key = f"{uuid.uuid4()}:{POINT_CODE}"
    page = await history_service.read_history(
        history_source, query=query(node_key), page=CursorParams(50, None)
    )
    assert page.items == []

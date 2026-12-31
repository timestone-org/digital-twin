"""台账采集器调度边界集成测试。

验证水位推进条件、空运行静默跳过、报脏标记以及异常列容错行为。
"""

from datetime import timedelta

import pytest
from conftest import AppContext
from sqlalchemy import text
from unit.dataset_fakes import FakeSetSink

from integration.collector_helpers import (
    CLOSED,
    POINT,
    aggregate_table,
    rows_of,
    run_pass,
    set_watermark,
    watermark_of,
)
from integration.dataset_helpers import (
    DIRTY_KEY,
    TABLES,
    ArchiveWriter,
    Sample,
    create_column,
    data_of,
)
from lib.utils.ids import uuid7
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog

pytestmark = pytest.mark.requires_postgres


async def test_a_written_pass_reports_the_table_as_dirty(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证写入新数据的采集拍会标记台账为脏。Args: app_context, archive。"""
    sink = FakeSetSink()
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="均温",
        name="均温",
        source="point",
        node_key=archive.node_key(POINT),
        agg="avg",
    )
    await archive.write(
        POINT, [Sample(ts=CLOSED + timedelta(minutes=5), value_num=10.0)]
    )
    await run_pass(
        app_context, (DatasetDirtyLog(sink=sink), archive), table_id=table["id"]
    )
    assert sink.members(DIRTY_KEY) == {table["code"]}


async def test_a_pass_that_writes_nothing_reports_nothing_dirty(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证未写入任何行的采集拍不产生脏标记。Args: app_context, archive。"""
    sink = FakeSetSink()
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="均温",
        name="均温",
        source="point",
        node_key=archive.node_key(POINT),
        agg="avg",
    )
    await run_pass(
        app_context, (DatasetDirtyLog(sink=sink), archive), table_id=table["id"]
    )
    assert sink.members(DIRTY_KEY) == set()


async def test_the_table_list_shows_the_watermark_it_advanced_to(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证台账详情返回最新推进后的采集水位。

    Args: app_context, archive, dirty。
    """
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="均温",
        name="均温",
        source="point",
        node_key=archive.node_key(POINT),
        agg="avg",
    )
    await archive.write(
        POINT, [Sample(ts=CLOSED + timedelta(minutes=5), value_num=10.0)]
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    detail = await app_context.client.get(f"{TABLES}/{table['id']}")
    assert detail.status_code == 200, detail.text
    assert data_of(detail)["last_collected_ts"] == "2026-08-24T04:00:00.000Z"


async def test_a_table_deleted_mid_tick_is_simply_skipped(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证采集目标台账已不存在时会直接跳过。

    Args: app_context, archive, dirty。
    """
    missing = str(uuid7())
    outcome = await run_pass(app_context, (dirty, archive), table_id=missing)
    assert outcome is None


async def test_a_table_already_caught_up_does_nothing(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证水位已追平且无尾部重算时不执行写入。

    Args: app_context, archive, dirty。
    """
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="均温",
        name="均温",
        source="point",
        node_key=archive.node_key(POINT),
        agg="avg",
    )
    await archive.write(
        POINT, [Sample(ts=CLOSED + timedelta(minutes=5), value_num=10.0)]
    )
    await set_watermark(app_context, table["id"], CLOSED)
    outcome = await run_pass(
        app_context, (dirty, archive), table_id=table["id"]
    )
    assert outcome is not None
    assert outcome.buckets == 0
    assert outcome.written == 0
    assert await rows_of(app_context.client, table["id"]) == []
    assert await watermark_of(app_context, table["id"]) == CLOSED


async def test_a_table_without_point_columns_keeps_its_watermark(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证没有点位列的台账不会推进采集水位。

    Args: app_context, archive, dirty。
    """
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client, table["id"], key="产量", name="产量"
    )
    outcome = await run_pass(
        app_context, (dirty, archive), table_id=table["id"]
    )
    assert outcome is not None
    assert outcome.is_awaiting_columns is True
    assert await watermark_of(app_context, table["id"]) is None


async def test_a_column_with_a_broken_binding_is_skipped(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证绑定格式异常的点位列会被跳过并保持等待列状态。

    Args: app_context, archive, dirty。
    """
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="均温",
        name="均温",
        source="point",
        node_key=archive.node_key(POINT),
        agg="avg",
    )
    await app_context.session.execute(
        text(
            "UPDATE platform.dataset_columns SET node_key = '没有冒号'"
            " WHERE table_id = CAST(:table_id AS uuid) AND key = '均温'"
        ),
        {"table_id": table["id"]},
    )
    outcome = await run_pass(
        app_context, (dirty, archive), table_id=table["id"]
    )
    assert outcome is not None
    assert outcome.is_awaiting_columns is True

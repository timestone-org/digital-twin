"""台账历史回填集成测试。

验证回填写入结果、水位保持、幂等更新、修正保留、公式收尾计算及取消关停语义。
"""

import uuid

import pytest
from conftest import AppContext

from integration.backfill_helpers import (
    POINT,
    Backfiller,
    aggregate_table,
    bucket_ago,
    seed,
)
from integration.collector_helpers import rows_of, watermark_of
from integration.dataset_helpers import DIRTY_KEY, ArchiveWriter, create_column
from platform_server.apps.dataset.crud import column_crud
from platform_server.apps.dataset.services.backfill_jobs import (
    STATUS_CANCELLED,
    STATUS_DONE,
)

pytestmark = pytest.mark.requires_postgres


async def a_point_table(context: AppContext, archive: ArchiveWriter) -> str:
    """创建绑定点位且按小时平均的台账并返回其标识。

    Args: context, archive。
    """
    table = await aggregate_table(context.client)
    await create_column(
        context.client,
        table["id"],
        key="均温",
        name="均温",
        source="point",
        node_key=archive.node_key(POINT),
        agg="avg",
    )
    return str(table["id"])


async def test_closed_buckets_in_the_range_become_rows(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证区间内已闭合桶会生成带样本数的采集行。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0, 20.0, 30.0)
    await seed(archive, bucket_ago(5), 40.0)

    state = await Backfiller(app_context, archive).start(
        table_id, since=bucket_ago(6), until=bucket_ago(5)
    )

    assert state["status"] == STATUS_DONE
    assert (state["total_buckets"], state["done_buckets"]) == (2, 2)
    assert state["written_rows"] == 2
    rows = await rows_of(app_context.client, table_id)
    assert [row["values"]["均温"] for row in rows] == [20.0, 40.0]
    assert [row["samples"]["均温"] for row in rows] == [3, 1]
    assert [row["source"] for row in rows] == ["collect", "collect"]


async def test_backfill_never_advances_the_collector_watermark(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证历史回填不会推进向前采集水位。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(4), 5.0)

    await Backfiller(app_context, archive).start(
        table_id, since=bucket_ago(4), until=bucket_ago(4)
    )

    assert await watermark_of(app_context, table_id) is None


async def test_an_empty_bucket_writes_no_row_at_all(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证无样本的时间桶不会写入空记录行。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(7), 1.0)

    state = await Backfiller(app_context, archive).start(
        table_id, since=bucket_ago(9), until=bucket_ago(7)
    )

    assert state["total_buckets"] == 3
    assert state["written_rows"] == 1
    assert len(await rows_of(app_context.client, table_id)) == 1


async def test_running_the_same_range_twice_updates_the_same_row(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证重复回填同一区间会原地更新同一行。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)
    backfiller = Backfiller(app_context, archive)
    await backfiller.start(table_id, since=bucket_ago(6), until=bucket_ago(6))
    first = await rows_of(app_context.client, table_id)

    await seed(archive, bucket_ago(6), 30.0, minute=35)
    await backfiller.start(table_id, since=bucket_ago(6), until=bucket_ago(6))

    second = await rows_of(app_context.client, table_id)
    assert len(second) == 1
    assert second[0]["row_id"] == first[0]["row_id"]
    assert second[0]["values"]["均温"] == 20.0


async def test_a_manual_correction_survives_a_backfill(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证人工修正值在回填重跑后依然保留生效。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)
    backfiller = Backfiller(app_context, archive)
    await backfiller.start(table_id, since=bucket_ago(6), until=bucket_ago(6))
    row = (await rows_of(app_context.client, table_id))[0]
    saved = await app_context.client.put(
        f"/api/v1/platform/dataset-tables/{table_id}"
        f"/records/{row['row_id']}/overrides?ts={row['ts']}",
        json={"values": {"均温": 99.0}},
    )
    assert saved.status_code == 200, saved.text

    await seed(archive, bucket_ago(6), 30.0, minute=35)
    await backfiller.start(table_id, since=bucket_ago(6), until=bucket_ago(6))

    after = (await rows_of(app_context.client, table_id))[0]
    assert after["values"]["均温"] == 99.0


async def test_formula_columns_are_computed_after_the_last_batch(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证回填收尾阶段会计算公式列结果。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await create_column(
        app_context.client,
        table_id,
        key="翻倍",
        name="翻倍",
        source="formula",
        formula="{均温} * 2",
    )
    await seed(archive, bucket_ago(6), 10.0, 20.0)

    state = await Backfiller(app_context, archive).start(
        table_id, since=bucket_ago(6), until=bucket_ago(6)
    )

    assert state["recomputed"] == 1
    assert state["recompute_failed"] == 0
    rows = await rows_of(app_context.client, table_id)
    assert rows[0]["computed"]["翻倍"] == 30.0


async def test_every_written_batch_reports_the_table_as_dirty(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证写入数据的回填批次会标记台账为脏。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    table = await app_context.client.get(
        f"/api/v1/platform/dataset-tables/{table_id}"
    )
    await seed(archive, bucket_ago(6), 10.0)

    await Backfiller(app_context, archive).start(
        table_id, since=bucket_ago(6), until=bucket_ago(6)
    )

    assert table.json()["data"]["code"] in app_context.dirty.members(DIRTY_KEY)


async def test_a_table_without_point_columns_says_so_instead_of_failing(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证缺少点位列的台账回填会完成并给出提示。Args: app_context, archive。"""
    table = await aggregate_table(app_context.client)
    await create_column(app_context.client, str(table["id"]), key="产量")

    state = await Backfiller(app_context, archive).start(
        str(table["id"]), since=bucket_ago(6), until=bucket_ago(5)
    )

    assert state["status"] == STATUS_DONE
    assert state["written_rows"] == 0
    assert "没有绑定点位的汇总列" in state["message"]


async def test_a_cancel_stops_the_run_at_a_batch_boundary(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证取消请求会在批边界停止回填且不写半批。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)
    backfiller = Backfiller(app_context, archive)
    await backfiller.jobs.request_cancel(uuid.UUID(table_id))

    state = await backfiller.run_now(
        table_id, since=bucket_ago(6), until=bucket_ago(6)
    )

    assert state.status == STATUS_CANCELLED
    assert state.written_rows == 0
    assert await rows_of(app_context.client, table_id) == []


async def test_starting_a_run_clears_the_flag_the_last_one_left(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证启动新回填会清除上一次遗留的取消标记。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)
    backfiller = Backfiller(app_context, archive)
    await backfiller.jobs.request_cancel(uuid.UUID(table_id))

    state = await backfiller.start(
        table_id, since=bucket_ago(6), until=bucket_ago(6)
    )

    assert state["status"] == STATUS_DONE
    assert state["written_rows"] == 1


async def test_a_process_shutdown_stops_the_run_and_says_it_was_cut_short(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证进程关停会中止回填并标记为失败原因。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)
    backfiller = Backfiller(app_context, archive)
    backfiller.stopped.set()

    state = await backfiller.run_now(
        table_id, since=bucket_ago(6), until=bucket_ago(6)
    )

    assert state.status == "failed"
    assert state.written_rows == 0
    assert "关停" in state.message


async def test_the_lock_is_released_once_the_job_is_done(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证回填完成后允许立即发起下一次回填。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)
    backfiller = Backfiller(app_context, archive)

    await backfiller.start(table_id, since=bucket_ago(6), until=bucket_ago(6))

    assert await backfiller.jobs.claim(uuid.UUID(table_id), "next") is True


async def test_losing_the_single_flight_lock_stops_the_run(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证失去单飞控制权后停止后续批次并保留已提交行。

    Args: app_context, archive。
    """
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)

    state = await Backfiller(app_context, archive).run_now(
        table_id, since=bucket_ago(6), until=bucket_ago(6)
    )

    assert state.status == "failed"
    assert "锁" in state.message
    assert state.written_rows == 1


async def test_a_batch_that_blows_its_budget_leaves_no_half_batch(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证单批超时会失败且不留下部分写入结果。Args: app_context, archive。"""
    table_id = await a_point_table(app_context, archive)
    await seed(archive, bucket_ago(6), 10.0)

    state = await Backfiller(
        app_context, archive, batch_timeout_s=0.000_001
    ).run_now(table_id, since=bucket_ago(6), until=bucket_ago(6))

    assert state.status == "failed"
    assert state.written_rows == 0
    assert await rows_of(app_context.client, table_id) == []


async def test_a_formula_that_cannot_compile_does_not_fail_the_backfill(
    app_context: AppContext, archive: ArchiveWriter
) -> None:
    """验证公式编译失败不影响原始值回填完成并记录说明。

    Args: app_context, archive。
    """
    table_id = await a_point_table(app_context, archive)
    await create_column(
        app_context.client,
        table_id,
        key="翻倍",
        name="翻倍",
        source="formula",
        formula="{均温} * 2",
    )
    await seed(archive, bucket_ago(6), 10.0)
    backfiller = Backfiller(app_context, archive)
    await _break_the_formula(app_context, table_id)

    state = await backfiller.start(
        table_id, since=bucket_ago(6), until=bucket_ago(6)
    )

    assert state["status"] == STATUS_DONE
    assert state["written_rows"] == 1
    assert state["recomputed"] == 0
    assert any("公式编译不过" in note for note in state["notes"])


async def _break_the_formula(context: AppContext, table_id: str) -> None:
    """构造自引用公式以模拟已存在的无效公式列。

    Args: context, table_id。
    """
    columns = await column_crud.list_by_table(
        context.session, uuid.UUID(table_id)
    )
    broken = next(column for column in columns if column.key == "翻倍")
    broken.formula = "{翻倍} + 1"
    await context.session.commit()

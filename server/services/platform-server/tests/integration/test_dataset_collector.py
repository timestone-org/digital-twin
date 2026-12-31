"""台账聚合采集器集成测试。

验证已闭合桶聚合写入、幂等更新、人工修正与录入保留、增量跨桶及公式计算语义。
"""

from datetime import timedelta

import pytest
from conftest import AppContext

from integration.collector_helpers import (
    CLOSED,
    HOUR,
    NOW,
    POINT,
    aggregate_table,
    rows_of,
    run_pass,
    set_watermark,
    watermark_of,
)
from integration.dataset_helpers import (
    HTTP_BAD_REQUEST,
    HTTP_OK,
    ArchiveWriter,
    Sample,
    code_of,
    create_column,
    record_url,
    records_url,
)
from platform_server.apps.dataset.services import record_history
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog

pytestmark = pytest.mark.requires_postgres

RECORD_INVALID = 41213  # 记录参数无效错误码


async def test_a_closed_bucket_becomes_one_row_with_its_sample_count(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证已闭合时间桶汇总为单条记录并保留样本数。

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
        POINT,
        [
            Sample(ts=CLOSED + timedelta(minutes=5), value_num=10.0),
            Sample(ts=CLOSED + timedelta(minutes=25), value_num=20.0),
            Sample(ts=CLOSED + timedelta(minutes=45), value_num=30.0),
        ],
    )
    outcome = await run_pass(
        app_context, (dirty, archive), table_id=table["id"]
    )
    assert outcome is not None
    assert outcome.written == 1
    rows = await rows_of(app_context.client, table["id"])
    assert len(rows) == 1
    assert rows[0]["values"]["均温"] == 20.0
    assert rows[0]["samples"]["均温"] == 3
    assert rows[0]["source"] == "collect"


async def test_the_still_open_bucket_is_never_written(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证未闭合桶不写入记录但水位仍推进到最后闭合桶。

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
        POINT, [Sample(ts=NOW - timedelta(minutes=1), value_num=99.0)]
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    assert await rows_of(app_context.client, table["id"]) == []
    assert await watermark_of(app_context, table["id"]) == CLOSED


async def test_running_twice_updates_the_same_row(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证尾部重算会就地更新同一桶记录并纳入迟到样本。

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
    first = await rows_of(app_context.client, table["id"])
    await archive.write(
        POINT, [Sample(ts=CLOSED + timedelta(minutes=50), value_num=30.0)]
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"], tail=1)
    second = await rows_of(app_context.client, table["id"])
    assert len(second) == 1
    assert second[0]["row_id"] == first[0]["row_id"]
    assert second[0]["values"]["均温"] == 20.0
    assert second[0]["samples"]["均温"] == 2


async def test_a_manual_correction_survives_the_next_pass(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证人工修正值在后续采集重算后依然优先生效。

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
    row = (await rows_of(app_context.client, table["id"]))[0]
    fixed = await app_context.client.put(
        f"{records_url(table['id'])}/{row['row_id']}/overrides",
        json={"values": {"均温": 77.0}, "reason": "现场核对"},
    )
    assert fixed.status_code == 200, fixed.text
    await run_pass(app_context, (dirty, archive), table_id=table["id"], tail=1)
    after = (await rows_of(app_context.client, table["id"]))[0]
    assert after["values"]["均温"] == 77.0
    assert after["overrides"]["均温"]["value"] == 77.0


async def test_a_typed_manual_value_is_not_overwritten_by_its_default(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证人工录入值不会被列默认值在后续采集中覆盖。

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
    await create_column(
        app_context.client,
        table["id"],
        key="班次",
        name="班次",
        data_type="string",
        default_value="早班",
    )
    await archive.write(
        POINT, [Sample(ts=CLOSED + timedelta(minutes=5), value_num=10.0)]
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    row = (await rows_of(app_context.client, table["id"]))[0]
    assert row["values"]["班次"] == "早班"
    typed = await app_context.client.patch(
        f"{records_url(table['id'])}/{row['row_id']}",
        json={"values": {"班次": "夜班"}},
    )
    assert typed.status_code == 200, typed.text
    await run_pass(app_context, (dirty, archive), table_id=table["id"], tail=1)
    after = (await rows_of(app_context.client, table["id"]))[0]
    assert after["values"]["班次"] == "夜班"


async def test_a_bucket_with_no_samples_gets_no_row_at_all(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证无样本时间桶不生成空记录。Args: app_context, archive, dirty。"""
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
        POINT,
        [
            Sample(ts=CLOSED - HOUR * 2 + timedelta(minutes=5), value_num=1.0),
            Sample(ts=CLOSED + timedelta(minutes=5), value_num=3.0),
        ],
    )
    await set_watermark(app_context, table["id"], CLOSED - HOUR * 3)
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    stamps = [
        row["ts"] for row in await rows_of(app_context.client, table["id"])
    ]
    assert len(stamps) == 2


async def test_delta_reaches_across_the_bucket_boundary(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证增量汇总按本桶末值减上一桶末值跨桶计算。

    Args: app_context, archive, dirty。
    """
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="用电量",
        name="用电量",
        source="point",
        node_key=archive.node_key(POINT),
        agg="delta",
    )
    await archive.write(
        POINT,
        [
            Sample(ts=CLOSED - HOUR + timedelta(minutes=30), value_num=100.0),
            Sample(ts=CLOSED + timedelta(minutes=30), value_num=130.0),
        ],
    )
    await set_watermark(app_context, table["id"], CLOSED - HOUR)
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    rows = await rows_of(app_context.client, table["id"])
    assert rows[-1]["values"]["用电量"] == 30.0


async def test_delta_without_a_previous_end_stays_blank(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证缺少前驱桶末值时增量结果保持为空。

    Args: app_context, archive, dirty。
    """
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="用电量",
        name="用电量",
        source="point",
        node_key=archive.node_key(POINT),
        agg="delta",
    )
    await archive.write(
        POINT,
        [
            Sample(ts=CLOSED + timedelta(minutes=5), value_num=100.0),
            Sample(ts=CLOSED + timedelta(minutes=55), value_num=130.0),
        ],
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    assert await rows_of(app_context.client, table["id"]) == []


async def test_a_text_point_on_a_numeric_mode_is_blank_and_does_not_stop(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证文本点位配数值聚合时仅该格留空且不阻断其他列。

    Args: app_context, archive, dirty。
    """
    table = await aggregate_table(app_context.client)
    await create_column(
        app_context.client,
        table["id"],
        key="状态均值",
        name="状态均值",
        source="point",
        node_key=archive.node_key("run_state"),
        agg="avg",
    )
    await create_column(
        app_context.client,
        table["id"],
        key="状态",
        name="状态",
        data_type="string",
        source="point",
        node_key=archive.node_key("run_state"),
        agg="last",
    )
    await archive.write(
        "run_state",
        [Sample(ts=CLOSED + timedelta(minutes=5), value_text="运行")],
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    row = (await rows_of(app_context.client, table["id"]))[0]
    assert row["values"]["状态"] == "运行"
    assert row["values"].get("状态均值") is None


async def test_the_formula_columns_are_recomputed_for_what_was_written(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证采集写入后会同步重算对应行的公式列结果。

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
    await create_column(
        app_context.client,
        table["id"],
        key="翻倍",
        name="翻倍",
        source="formula",
        formula="{均温} * 2",
    )
    await archive.write(
        POINT, [Sample(ts=CLOSED + timedelta(minutes=5), value_num=21.0)]
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    row = (await rows_of(app_context.client, table["id"]))[0]
    assert row["computed"]["翻倍"] == 42.0


async def test_a_formula_history_over_the_cap_still_commits_the_raw_rows(
    app_context: AppContext,
    archive: ArchiveWriter,
    dirty: DatasetDirtyLog,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证公式历史超限时仍提交原始采集行并推进水位。

    Args: app_context, archive, dirty, monkeypatch。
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
    await create_column(
        app_context.client,
        table["id"],
        key="日累计",
        name="日累计",
        source="formula",
        formula="SUM_OVER({均温}, '1d')",
    )
    await archive.write(
        POINT,
        [
            Sample(ts=CLOSED - HOUR + timedelta(minutes=5), value_num=20.0),
            Sample(ts=CLOSED + timedelta(minutes=5), value_num=21.0),
        ],
    )
    runner = (dirty, archive)
    await run_pass(app_context, runner, table_id=table["id"], now=NOW - HOUR)
    monkeypatch.setattr(record_history, "MAX_FORMULA_HISTORY_ROWS", 0)

    outcome = await run_pass(app_context, runner, table_id=table["id"])

    assert outcome is not None
    assert outcome.written == 1
    rows = await rows_of(app_context.client, table["id"])
    assert sorted(row["values"]["均温"] for row in rows) == [20.0, 21.0]
    assert await watermark_of(app_context, table["id"]) == CLOSED


async def test_a_collected_row_refuses_to_move_away_from_its_bucket(
    app_context: AppContext, archive: ArchiveWriter, dirty: DatasetDirtyLog
) -> None:
    """验证采集行不允许修改其所属时间桶时刻。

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
        POINT, [Sample(ts=CLOSED + timedelta(minutes=5), value_num=21.0)]
    )
    await run_pass(app_context, (dirty, archive), table_id=table["id"])
    row = (await rows_of(app_context.client, table["id"]))[0]
    url = record_url(table["id"], row["row_id"], row["ts"])
    moved = (CLOSED + timedelta(minutes=10)).isoformat()

    response = await app_context.client.patch(
        url, json={"ts": moved, "values": {}}
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == RECORD_INVALID
    assert [item["field"] for item in response.json()["details"]] == ["ts"]
    kept = await app_context.client.patch(
        url, json={"ts": row["ts"], "values": {}}
    )
    assert kept.status_code == HTTP_OK

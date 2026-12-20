"""验证台账最新行、时间序列、重算与历史公式引用接口的契约。"""

import httpx
import pytest
from conftest import AppContext
from unit.dataset_fakes import FakeSetSink

from integration.dataset_helpers import (
    DIRTY_KEY,
    TABLES,
    create_column,
    create_record,
    create_table,
    data_of,
    run_recompute,
)

pytestmark = pytest.mark.requires_postgres

NODE_KEY = "0192f0c0-0000-7000-8000-00000000abcd:outlet_temp"  # 测试用点位键
# 连续小时时间戳
HOURS = [f"2026-08-23T0{hour}:00:00.000Z" for hour in range(1, 5)]


def latest_url(table_id: str) -> str:
    """构造台账最新行接口地址。Args: table_id。"""
    return f"{TABLES}/{table_id}/latest"


def series_url(table_id: str, keys: str) -> str:
    """构造台账时间序列接口地址。Args: table_id, keys。"""
    return f"{TABLES}/{table_id}/series?keys={keys}"


async def seed_hourly(
    client: httpx.AsyncClient, values: list[float], **column: object
) -> str:
    """创建台账并按小时写入样本行。

    Args: client, values, column。
    """
    table = await create_table(client)
    await create_column(client, table["id"], key="产量", **column)
    for moment, value in zip(HOURS, values, strict=False):
        await create_record(
            client, str(table["id"]), ts=moment, values={"产量": value}
        )
    return str(table["id"])


async def test_latest_gives_the_newest_row(
    app_client: httpx.AsyncClient,
) -> None:
    """验证最新行接口返回时间戳最新的记录。Args: app_client。"""
    table_id = await seed_hourly(app_client, [1.0, 2.0, 3.0])

    latest = data_of(await app_client.get(latest_url(table_id)))

    assert latest["ts"] == HOURS[2]
    assert latest["values"] == {"产量": 3.0}


async def test_latest_on_an_empty_table_is_not_an_error(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空台账查询最新行返回空值而非错误。Args: app_client。"""
    table = await create_table(app_client)

    latest = data_of(await app_client.get(latest_url(str(table["id"]))))

    assert latest == {"ts": None, "values": {}, "computed": {}}


async def test_latest_reports_the_corrected_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证最新行接口返回人工修正后的数值。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"温度": 25}
    )

    latest = data_of(await app_client.get(latest_url(str(table["id"]))))

    assert latest["values"] == {"温度": 25.0}


async def test_a_series_comes_back_oldest_first(
    app_client: httpx.AsyncClient,
) -> None:
    """验证时间序列按时间升序返回且未截断。Args: app_client。"""
    table_id = await seed_hourly(app_client, [1.0, 2.0, 3.0])

    result = data_of(await app_client.get(series_url(table_id, "产量")))

    assert [point["ts"] for point in result["series"]["产量"]] == HOURS[:3]
    assert result["is_truncated"] is False


async def test_a_series_of_exactly_the_limit_is_not_truncated(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未超出上限的时间序列不会误报截断。Args: app_client。"""
    table_id = await seed_hourly(app_client, [1.0, 2.0, 3.0])

    result = data_of(await app_client.get(series_url(table_id, "产量")))

    assert result["is_truncated"] is False
    assert len(result["series"]["产量"]) == 3


async def test_a_series_without_keys_is_a_client_error(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少列名参数时时间序列接口返回 400。Args: app_client。"""
    table_id = await seed_hourly(app_client, [1.0])

    response = await app_client.get(f"{TABLES}/{table_id}/series?keys=")

    assert response.status_code == 400


async def test_a_series_skips_the_periods_that_have_no_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证时间序列跳过缺失值的时段而不补零。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(app_client, table["id"], key="备注", name="备注")
    await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"备注": 1}
    )
    await create_record(
        app_client, str(table["id"]), ts=HOURS[1], values={"产量": 2}
    )

    result = data_of(await app_client.get(series_url(str(table["id"]), "产量")))

    assert [point["value"] for point in result["series"]["产量"]] == [2.0]


async def test_a_previous_row_reference_reads_the_row_before_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证跨行公式引用可读取上一行数值。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="读数")
    await create_column(
        app_client,
        table["id"],
        key="增量",
        source="formula",
        formula="{读数} - PREV({读数})",
    )
    for moment, value in zip(HOURS[:2], [10, 25], strict=True):
        created = await create_record(
            app_client, str(table["id"]), ts=moment, values={"读数": value}
        )

    assert created["record"]["computed"] == {"增量": 15.0}


async def test_a_window_aggregate_covers_the_rows_inside_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证时间窗聚合公式覆盖窗口内的全部记录。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client,
        table["id"],
        key="近三小时",
        source="formula",
        formula="SUM_OVER({产量}, '3h')",
    )
    for moment, value in zip(HOURS[:3], [1, 2, 3], strict=True):
        created = await create_record(
            app_client, str(table["id"]), ts=moment, values={"产量": value}
        )

    assert created["record"]["computed"] == {"近三小时": 6.0}


async def test_a_whole_table_aggregate_sees_every_row(
    app_client: httpx.AsyncClient,
) -> None:
    """验证整表聚合公式覆盖台账全部行。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client,
        table["id"],
        key="最大值",
        source="formula",
        formula="MAX_ALL({产量})",
    )
    for moment, value in zip(HOURS[:3], [5, 9, 2], strict=True):
        created = await create_record(
            app_client, str(table["id"]), ts=moment, values={"产量": value}
        )

    assert created["record"]["computed"] == {"最大值": 9.0}


async def test_a_whole_table_aggregate_reads_the_corrected_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证整表聚合公式使用人工修正后的值。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    await create_column(
        app_client,
        table["id"],
        key="最大值",
        source="formula",
        formula="MAX_ALL({温度})",
    )
    created = await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"温度": 25}
    )

    assert created["record"]["computed"] == {"最大值": 25.0}


async def test_a_cross_table_reference_reads_the_other_ledger(
    app_client: httpx.AsyncClient,
) -> None:
    """验证跨表公式引用可读取其他台账的数值。Args: app_client。"""
    source = await create_table(app_client, code="water", name="水量")
    await create_column(app_client, source["id"], key="进水")
    await create_record(
        app_client, str(source["id"]), ts=HOURS[0], values={"进水": 40}
    )
    target = await create_table(app_client, code="energy", name="能耗")
    await create_column(
        app_client,
        target["id"],
        key="折算",
        source="formula",
        formula="{water.进水} / 2",
    )

    created = await create_record(app_client, str(target["id"]), ts=HOURS[1])

    assert created["record"]["computed"] == {"折算": 20.0}


async def test_editing_a_historical_row_reports_stale_downstream(
    app_client: httpx.AsyncClient,
) -> None:
    """验证编辑历史行时上报下游公式过期标记。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="读数")
    await create_column(
        app_client,
        table["id"],
        key="增量",
        source="formula",
        formula="{读数} - PREV({读数})",
    )
    first = await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"读数": 10}
    )
    await create_record(
        app_client, str(table["id"]), ts=HOURS[1], values={"读数": 25}
    )

    response = await app_client.patch(
        f"{TABLES}/{table['id']}/records/{first['record']['row_id']}"
        f"?ts={HOURS[0]}",
        json={"values": {"读数": 12}},
    )

    assert data_of(response)["has_stale_downstream"] is True


async def test_a_table_without_history_formulas_never_goes_stale(
    app_client: httpx.AsyncClient,
) -> None:
    """验证无历史引用公式的台账不会上报下游过期。Args: app_client。"""
    table_id = await seed_hourly(app_client, [1.0, 2.0])

    created = await create_record(
        app_client, table_id, ts=HOURS[2], values={"产量": 3}
    )

    assert created["has_stale_downstream"] is False


async def test_recompute_repairs_the_stale_downstream_rows(
    app_context: AppContext,
) -> None:
    """验证重算任务可修复历史编辑导致的过期下游结果。Args: app_context。"""
    app_client = app_context.client
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="读数")
    await create_column(
        app_client,
        table["id"],
        key="增量",
        source="formula",
        formula="{读数} - PREV({读数})",
    )
    first = await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"读数": 10}
    )
    await create_record(
        app_client, str(table["id"]), ts=HOURS[1], values={"读数": 25}
    )
    await app_client.patch(
        f"{TABLES}/{table['id']}/records/{first['record']['row_id']}"
        f"?ts={HOURS[0]}",
        json={"values": {"读数": 12}},
    )

    _, outcome = await run_recompute(app_context, str(table["id"]))
    series = data_of(await app_client.get(series_url(str(table["id"]), "增量")))

    assert (outcome["recomputed"], outcome["failed"]) == (2, 0)
    assert [point["value"] for point in series["series"]["增量"]] == [13.0]


async def test_recompute_on_a_table_without_formulas_does_nothing(
    app_context: AppContext,
) -> None:
    """验证对无公式台账执行重算会直接完成且无变更。Args: app_context。"""
    app_client = app_context.client
    table_id = await seed_hourly(app_client, [1.0])

    _, outcome = await run_recompute(app_context, table_id)

    assert (outcome["status"], outcome["recomputed"], outcome["failed"]) == (
        "done",
        0,
        0,
    )
    assert (outcome["is_truncated"], outcome["limit"]) == (False, 200000)


async def test_recompute_marks_the_table_dirty(
    app_context: AppContext,
    dirty_marks: FakeSetSink,
) -> None:
    """验证重算完成后将台账标记为脏数据。Args: app_context, dirty_marks。"""
    app_client = app_context.client
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client,
        table["id"],
        key="双倍",
        source="formula",
        formula="{产量} * 2",
    )
    await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"产量": 1}
    )
    dirty_marks.sets.clear()

    await run_recompute(app_context, str(table["id"]))

    assert dirty_marks.members(DIRTY_KEY) == {table["code"]}


async def test_a_failing_formula_only_poisons_its_own_cell(
    app_client: httpx.AsyncClient,
) -> None:
    """验证单列公式失败仅记录该列错误而不影响其他列。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(app_client, table["id"], key="班次", data_type="string")
    await create_column(
        app_client,
        table["id"],
        key="算不出",
        source="formula",
        formula="{班次} * 2",
    )
    await create_column(
        app_client,
        table["id"],
        key="双倍",
        source="formula",
        formula="{产量} * 2",
    )

    created = await create_record(
        app_client,
        str(table["id"]),
        ts=HOURS[0],
        values={"产量": 3, "班次": "早班"},
    )

    record = created["record"]
    assert record["computed"]["双倍"] == 6.0
    assert record["computed"]["算不出"] is None
    assert "算不出" in record["compute_error"]


async def test_recomputing_after_the_only_formula_loses_its_source_records_why(
    app_context: AppContext,
) -> None:
    """验证上游台账删除后重算会保留错误原因并清空旧值。Args: app_context。"""
    client = app_context.client
    source = await create_table(client, code="upstream")
    await create_column(client, source["id"], key="v", name="来源数值")
    await create_record(client, source["id"], ts=HOURS[0], values={"v": 7})
    dest = await create_table(client, code="weekly")
    await create_column(client, dest["id"], key="raw", name="原始项")
    await create_column(
        client,
        dest["id"],
        key="total",
        name="合计",
        source="formula",
        formula="{upstream.v}+{raw}",
    )
    old = await create_record(
        client, dest["id"], ts=HOURS[1], values={"raw": 3}
    )
    assert old["record"]["computed"]["total"] == 10

    removed = await client.delete(
        f"{TABLES}/{source['id']}", params={"force": True}
    )
    assert removed.status_code == 204
    new = await create_record(
        client, dest["id"], ts=HOURS[2], values={"raw": 4}
    )
    assert new["record"]["values"] == {"raw": 4}
    assert "upstream" in new["record"]["compute_error"]["total"]

    await run_recompute(app_context, dest["id"])
    records = data_of(await client.get(f"{TABLES}/{dest['id']}/records"))[
        "items"
    ]
    assert len(records) == 2
    for record in records:
        assert record["computed"].get("total") is None
        assert "upstream" in record["compute_error"]["total"]


async def test_a_whole_table_aggregate_over_a_formula_column_converges(
    app_client: httpx.AsyncClient,
) -> None:
    """验证针对公式列的整表聚合结果可收敛到正确值。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client,
        table["id"],
        key="双倍",
        source="formula",
        formula="{产量} * 2",
    )
    await create_column(
        app_client,
        table["id"],
        key="双倍最大",
        source="formula",
        formula="MAX_ALL({双倍})",
    )

    created = await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"产量": 3}
    )

    assert created["record"]["computed"]["双倍最大"] == 6.0


async def test_recompute_over_an_empty_range_touches_nothing(
    app_context: AppContext,
) -> None:
    """验证空时间范围内执行重算不处理任何记录。Args: app_context。"""
    app_client = app_context.client
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client,
        table["id"],
        key="双倍",
        source="formula",
        formula="{产量} * 2",
    )
    await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"产量": 1}
    )

    _, outcome = await run_recompute(
        app_context, str(table["id"]), since=HOURS[3]
    )

    assert (outcome["recomputed"], outcome["is_truncated"]) == (0, False)


async def test_recomputing_a_tail_range_still_sees_the_rows_before_it(
    app_context: AppContext,
) -> None:
    """验证局部时间范围重算仍能参考范围前的历史行。Args: app_context。"""
    app_client = app_context.client
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client,
        table["id"],
        key="近三小时",
        source="formula",
        formula="SUM_OVER({产量}, '3h')",
    )
    for moment, value in zip(HOURS[:3], [1, 2, 3], strict=True):
        await create_record(
            app_client, str(table["id"]), ts=moment, values={"产量": value}
        )

    await run_recompute(app_context, str(table["id"]), since=HOURS[2])
    series = data_of(
        await app_client.get(series_url(str(table["id"]), "近三小时"))
    )

    assert [point["value"] for point in series["series"]["近三小时"]] == [
        1.0,
        3.0,
        6.0,
    ]


async def test_the_recompute_receipt_names_the_rows_that_failed(
    app_context: AppContext,
) -> None:
    """验证重算结果回执会报告失败数量与求值错误说明。Args: app_context。"""
    app_client = app_context.client
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="班次", data_type="string")
    await create_column(
        app_client,
        table["id"],
        key="算不出",
        source="formula",
        formula="{班次} * 2",
    )
    await create_record(
        app_client, str(table["id"]), ts=HOURS[0], values={"班次": "早班"}
    )

    _, outcome = await run_recompute(app_context, str(table["id"]))

    assert outcome["failed"] == 1
    assert "求值错误" in outcome["message"]

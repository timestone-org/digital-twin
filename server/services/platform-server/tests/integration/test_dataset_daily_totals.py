"""自然日合计公式集成测试。

验证当日窗口统计、完整度判断、跨表汇总与历史窗口上限拒绝语义。
"""

from typing import Any

import httpx
import pytest
from conftest import AppContext

from integration.dataset_helpers import (
    HTTP_BAD_REQUEST,
    HTTP_OK,
    TABLES,
    create_column,
    create_record,
    create_table,
    data_of,
    record_url,
    run_recompute,
)
from platform_server.apps.dataset.services import record_history

pytestmark = pytest.mark.requires_postgres

YESTERDAY = "2026-10-22T15:55:00Z"  # 前一日末样本时刻
MIDNIGHT = "2026-10-22T16:00:00Z"  # 本地零点对应时刻
FIVE_MINUTES = "2026-10-22T16:05:00Z"  # 零点后五分钟时刻
TEN_MINUTES = "2026-10-22T16:10:00Z"  # 零点后十分钟时刻


async def daily_table(client: httpx.AsyncClient) -> str:
    """建立带当日普通与完整合计的表。Args: client。"""
    table = await create_table(client)
    table_id = str(table["id"])
    await create_column(client, table_id, key="电量", name="电量")
    for key, formula in (
        ("普通日和", "SUM_OVER({电量}, 'today')"),
        ("完整日和", "SUM_COMPLETE_OVER({电量}, 'today', 300)"),
    ):
        await create_column(
            client,
            table_id,
            key=key,
            name=key,
            source="formula",
            formula=formula,
        )
    return table_id


async def record(
    client: httpx.AsyncClient, table_id: str, moment: str, **values: Any
) -> dict[str, Any]:
    """录入后返回生效行。Args: client, table_id, moment, values。"""
    created = await create_record(client, table_id, ts=moment, values=values)
    return dict(created["record"])


async def test_single_row_compute_loads_the_local_midnight_bucket(
    app_client: httpx.AsyncClient,
) -> None:
    """验证单行计算仅汇总本地当日零点起的数据。Args: app_client。"""
    table_id = await daily_table(app_client)
    await record(app_client, table_id, YESTERDAY, 电量=90)
    await record(app_client, table_id, MIDNIGHT, 电量=2)

    current = await record(app_client, table_id, FIVE_MINUTES, 电量=3)

    assert current["computed"] == {"普通日和": 5.0, "完整日和": 5.0}


async def test_missing_cells_do_not_become_a_complete_day_total(
    app_client: httpx.AsyncClient,
) -> None:
    """验证存在缺失格时完整日合计返回空值。Args: app_client。"""
    table_id = await daily_table(app_client)
    await create_column(app_client, table_id, key="备注", name="备注")
    await record(app_client, table_id, MIDNIGHT, 电量=2)
    await record(app_client, table_id, FIVE_MINUTES, 备注=1)

    current = await record(app_client, table_id, TEN_MINUTES, 电量=4)

    assert current["computed"] == {"普通日和": 6.0, "完整日和": None}


async def test_recomputing_a_tail_keeps_all_of_todays_earlier_buckets(
    app_context: AppContext,
) -> None:
    """验证尾部重算会纳入当日更早时间桶的更新值。Args: app_context。"""
    app_client = app_context.client
    table_id = await daily_table(app_client)
    first = await record(app_client, table_id, MIDNIGHT, 电量=2)
    await record(app_client, table_id, FIVE_MINUTES, 电量=3)
    await record(app_client, table_id, TEN_MINUTES, 电量=4)
    changed = await app_client.patch(
        record_url(table_id, first["row_id"], MIDNIGHT),
        json={"values": {"电量": 7}},
    )
    assert changed.status_code == HTTP_OK

    _, outcome = await run_recompute(app_context, table_id, since=TEN_MINUTES)
    latest = data_of(await app_client.get(f"{TABLES}/{table_id}/latest"))

    assert (outcome["status"], outcome["recomputed"]) == ("done", 1)
    assert latest["computed"] == {"普通日和": 14.0, "完整日和": 14.0}


async def test_cross_table_day_totals_include_zero_clock_and_exclude_yesterday(
    app_client: httpx.AsyncClient,
) -> None:
    """验证跨表日合计包含当日零点并排除前一日数据。Args: app_client。"""
    source = await create_table(
        app_client, code="energy_source", name="能量来源"
    )
    await create_column(app_client, source["id"], key="电量", name="电量")
    for moment, value in ((YESTERDAY, 90), (MIDNIGHT, 2), (FIVE_MINUTES, 3)):
        await record(app_client, source["id"], moment, 电量=value)
    target = await create_table(
        app_client, code="energy_total", name="能量合计"
    )
    await create_column(
        app_client,
        target["id"],
        key="日合计",
        name="日合计",
        source="formula",
        formula="SUM_COMPLETE_OVER({energy_source.电量}, 'today', 300)",
    )

    current = await record(app_client, target["id"], FIVE_MINUTES)

    assert current["computed"] == {"日合计": 5.0}


async def test_a_counter_reset_keeps_the_daily_total_unknown(
    app_client: httpx.AsyncClient,
) -> None:
    """验证累计表读数回零时完整日合计保持为空。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="累计电量", name="累计电量"
    )
    await create_column(
        app_client,
        table["id"],
        key="增量",
        name="增量",
        source="formula",
        formula=(
            "IF({累计电量} < PREV({累计电量}), None, "
            "{累计电量} - PREV({累计电量}))"
        ),
    )
    await create_column(
        app_client,
        table["id"],
        key="当日电量",
        name="当日电量",
        source="formula",
        formula="SUM_COMPLETE_OVER({增量}, 'today', 300)",
    )
    for moment, value in ((YESTERDAY, 100), (MIDNIGHT, 102), (FIVE_MINUTES, 1)):
        await record(app_client, table["id"], moment, 累计电量=value)

    current = await record(app_client, table["id"], TEN_MINUTES, 累计电量=4)

    assert current["computed"] == {"增量": 3.0, "当日电量": None}


async def test_recomputing_from_midnight_keeps_the_previous_meter_reading(
    app_context: AppContext,
) -> None:
    """验证从零点重算仍保留前一日末读数以计算跨日增量。Args: app_context。"""
    app_client = app_context.client
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="累计电量", name="累计电量"
    )
    await create_column(
        app_client,
        table["id"],
        key="增量",
        name="增量",
        source="formula",
        formula="{累计电量} - PREV({累计电量})",
    )
    await create_column(
        app_client,
        table["id"],
        key="当日电量",
        name="当日电量",
        source="formula",
        formula="SUM_COMPLETE_OVER({增量}, 'today', 300)",
    )
    for moment, value in (
        (YESTERDAY, 100),
        (MIDNIGHT, 102),
        (FIVE_MINUTES, 105),
    ):
        await record(app_client, table["id"], moment, 累计电量=value)

    _, outcome = await run_recompute(
        app_context, str(table["id"]), since=MIDNIGHT
    )
    latest = data_of(await app_client.get(f"{TABLES}/{table['id']}/latest"))

    assert outcome["status"] == "done"
    assert latest["computed"] == {"增量": 3.0, "当日电量": 5.0}


async def test_history_prefetch_limit_is_an_explicit_failure(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证历史样本超过上限时录入返回明确错误。

    Args: app_client, monkeypatch。
    """
    table_id = await daily_table(app_client)
    for moment, value in ((MIDNIGHT, 2), (FIVE_MINUTES, 3), (TEN_MINUTES, 4)):
        await record(app_client, table_id, moment, 电量=value)
    monkeypatch.setattr(record_history, "MAX_FORMULA_HISTORY_ROWS", 2)

    response = await app_client.post(
        f"{TABLES}/{table_id}/records",
        json={"ts": "2026-10-22T16:15:00Z", "values": {"电量": 5}},
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert "历史预取超过" in response.json()["message"]


async def test_a_history_window_at_exactly_the_limit_still_computes(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证历史样本数恰好等于上限时仍可正常计算。

    Args: app_client, monkeypatch。
    """
    table_id = await daily_table(app_client)
    await record(app_client, table_id, MIDNIGHT, 电量=2)
    monkeypatch.setattr(record_history, "MAX_FORMULA_HISTORY_ROWS", 1)

    current = await record(app_client, table_id, FIVE_MINUTES, 电量=3)

    assert current["computed"] == {"普通日和": 5.0, "完整日和": 5.0}


async def test_recompute_seeds_refuse_a_truncated_history_window(
    app_context: AppContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重算预取超限时任务失败并保留错误原因。

    Args: app_context, monkeypatch。
    """
    app_client = app_context.client
    table_id = await daily_table(app_client)
    for moment, value in ((MIDNIGHT, 2), (FIVE_MINUTES, 3), (TEN_MINUTES, 4)):
        await record(app_client, table_id, moment, 电量=value)
    monkeypatch.setattr(record_history, "MAX_FORMULA_HISTORY_ROWS", 1)

    _, outcome = await run_recompute(app_context, table_id, since=TEN_MINUTES)

    assert outcome["status"] == "failed"
    assert "历史预取超过" in outcome["message"]


async def test_cross_table_windows_refuse_a_truncated_history_window(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证跨表窗口历史超限时同样返回明确错误。

    Args: app_client, monkeypatch。
    """
    source = await create_table(
        app_client, code="energy_source", name="能量来源"
    )
    await create_column(app_client, source["id"], key="电量", name="电量")
    await record(app_client, source["id"], MIDNIGHT, 电量=2)
    await record(app_client, source["id"], FIVE_MINUTES, 电量=3)
    target = await create_table(
        app_client, code="energy_total", name="能量合计"
    )
    await create_column(
        app_client,
        target["id"],
        key="日合计",
        name="日合计",
        source="formula",
        formula="SUM_COMPLETE_OVER({energy_source.电量}, 'today', 300)",
    )
    monkeypatch.setattr(record_history, "MAX_FORMULA_HISTORY_ROWS", 1)

    response = await app_client.post(
        f"{TABLES}/{target['id']}/records",
        json={"ts": FIVE_MINUTES, "values": {}},
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert "历史预取超过" in response.json()["message"]

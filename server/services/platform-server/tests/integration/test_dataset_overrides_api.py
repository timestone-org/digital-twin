"""验证人工修正的写入、撤销、按列批量撤销及联动重算契约。"""

import httpx
import pytest
from unit.dataset_fakes import FakeSetSink

from integration.dataset_helpers import (
    DIRTY_KEY,
    HTTP_BAD_REQUEST,
    create_column,
    create_record,
    create_table,
    data_of,
    overrides_url,
)

pytestmark = pytest.mark.requires_postgres

# 测试用点位节点键
NODE_KEY = "0192f0c0-0000-7000-8000-00000000abcd:outlet_temp"
MOMENT = "2026-08-23T10:00:00.000Z"  # 测试记录基准时刻


async def seed(client: httpx.AsyncClient) -> tuple[str, str, str]:
    """创建带点位汇总列的台账及一行数据并返回标识元组。Args: client。"""
    table = await create_table(client)
    await create_column(
        client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    created = await create_record(client, str(table["id"]), ts=MOMENT)
    return str(table["id"]), str(table["code"]), created["record"]["row_id"]


async def test_a_correction_becomes_the_effective_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证人工修正写入后成为有效值并保留修正原因。Args: app_client。"""
    table_id, _code, row_id = await seed(app_client)

    response = await app_client.put(
        overrides_url(table_id, row_id, MOMENT),
        json={"values": {"温度": 25}, "reason": "仪表故障"},
    )

    record = data_of(response)["record"]
    assert record["values"] == {"温度": 25.0}
    assert record["overrides"]["温度"]["reason"] == "仪表故障"


async def test_a_manual_column_refuses_a_correction(
    app_client: httpx.AsyncClient,
) -> None:
    """验证对人工录入列提交修正返回请求错误。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    created = await create_record(
        app_client, str(table["id"]), ts=MOMENT, values={"产量": 1}
    )

    response = await app_client.put(
        overrides_url(str(table["id"]), created["record"]["row_id"], MOMENT),
        json={"values": {"产量": 9}},
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_a_formula_column_refuses_a_correction(
    app_client: httpx.AsyncClient,
) -> None:
    """验证对公式列提交修正返回请求错误。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client,
        table["id"],
        key="双倍",
        source="formula",
        formula="{产量} * 2",
    )
    created = await create_record(
        app_client, str(table["id"]), ts=MOMENT, values={"产量": 1}
    )

    response = await app_client.put(
        overrides_url(str(table["id"]), created["record"]["row_id"], MOMENT),
        json={"values": {"双倍": 9}},
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_an_unknown_column_refuses_a_correction(
    app_client: httpx.AsyncClient,
) -> None:
    """验证对不存在的列提交修正返回请求错误。Args: app_client。"""
    table_id, _code, row_id = await seed(app_client)

    response = await app_client.put(
        overrides_url(table_id, row_id, MOMENT),
        json={"values": {"根本没有这一列": 1}},
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_submitting_an_empty_value_revokes_and_says_so(
    app_client: httpx.AsyncClient,
) -> None:
    """验证提交空值会撤销对应列的修正并在回执中列明。Args: app_client。"""
    table_id, _code, row_id = await seed(app_client)
    await app_client.put(
        overrides_url(table_id, row_id, MOMENT), json={"values": {"温度": 25}}
    )

    response = await app_client.put(
        overrides_url(table_id, row_id, MOMENT), json={"values": {"温度": ""}}
    )

    saved = data_of(response)
    assert saved["cleared"] == ["温度"]
    assert saved["record"]["overrides"] is None


async def test_a_correction_feeds_the_formula_that_reads_that_column(
    app_client: httpx.AsyncClient,
) -> None:
    """验证人工修正写入后立即驱动依赖公式重算。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    await create_column(
        app_client,
        table["id"],
        key="两倍温度",
        source="formula",
        formula="{温度} * 2",
    )
    created = await create_record(app_client, str(table["id"]), ts=MOMENT)
    row_id = created["record"]["row_id"]

    response = await app_client.put(
        overrides_url(str(table["id"]), row_id, MOMENT),
        json={"values": {"温度": 25}},
    )

    assert data_of(response)["record"]["computed"] == {"两倍温度": 50.0}


async def test_clearing_a_row_puts_the_formula_back_on_the_raw_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证撤销行修正后依赖公式恢复基于原始值计算。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    await create_column(
        app_client,
        table["id"],
        key="两倍温度",
        source="formula",
        formula="{温度} * 2",
    )
    created = await create_record(app_client, str(table["id"]), ts=MOMENT)
    row_id = created["record"]["row_id"]
    await app_client.put(
        overrides_url(str(table["id"]), row_id, MOMENT),
        json={"values": {"温度": 25}},
    )

    response = await app_client.delete(
        overrides_url(str(table["id"]), row_id, MOMENT)
    )

    saved = data_of(response)
    assert saved["cleared"] == ["温度"]
    assert saved["record"]["computed"] == {"两倍温度": None}


async def test_clearing_a_row_without_corrections_says_so(
    app_client: httpx.AsyncClient,
) -> None:
    """验证撤销无修正记录的行返回明确提示。Args: app_client。"""
    table_id, _code, row_id = await seed(app_client)

    response = await app_client.delete(overrides_url(table_id, row_id, MOMENT))

    assert response.json()["message"] == "该行没有人工修正"
    assert data_of(response)["cleared"] == []


async def test_clearing_only_the_named_keys_leaves_the_others(
    app_client: httpx.AsyncClient,
) -> None:
    """验证按列名撤销修正时保留其余列的修正值。Args: app_client。"""
    table = await create_table(app_client)
    for key, node in (("温度", NODE_KEY), ("湿度", f"{NODE_KEY}2")):
        await create_column(
            app_client, table["id"], key=key, source="point", node_key=node
        )
    created = await create_record(app_client, str(table["id"]), ts=MOMENT)
    row_id = created["record"]["row_id"]
    await app_client.put(
        overrides_url(str(table["id"]), row_id, MOMENT),
        json={"values": {"温度": 25, "湿度": 40}},
    )

    response = await app_client.request(
        "DELETE",
        overrides_url(str(table["id"]), row_id, MOMENT),
        json={"keys": ["温度"]},
    )

    assert set(data_of(response)["record"]["overrides"]) == {"湿度"}


async def test_a_bulk_clear_sweeps_the_named_column_over_a_range(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批量撤销按时间范围清除指定列的人工修正。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    moments = [f"2026-08-23T1{hour}:00:00.000Z" for hour in range(3)]
    for moment in moments:
        created = await create_record(
            app_client, str(table["id"]), ts=moment, values={"温度": 25}
        )
        assert created["record"]["overrides"] is not None

    response = await app_client.post(
        f"/api/v1/platform/dataset-tables/{table['id']}/overrides:clear",
        json={"column_keys": ["温度"], "since": moments[1]},
    )

    outcome = data_of(response)
    assert (outcome["cleared_rows"], outcome["cleared_cells"]) == (2, 2)


async def test_a_bulk_clear_of_an_unknown_column_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批量撤销包含未知列时返回请求错误。Args: app_client。"""
    table_id, _code, _row_id = await seed(app_client)

    response = await app_client.post(
        f"/api/v1/platform/dataset-tables/{table_id}/overrides:clear",
        json={"column_keys": ["根本没有这一列"]},
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_writing_a_correction_marks_the_table_dirty(
    app_client: httpx.AsyncClient, dirty_marks: FakeSetSink
) -> None:
    """验证写入人工修正后将所属台账标记为脏。Args: app_client, dirty_marks。"""
    table_id, code, row_id = await seed(app_client)
    dirty_marks.sets.clear()

    await app_client.put(
        overrides_url(table_id, row_id, MOMENT), json={"values": {"温度": 25}}
    )

    assert dirty_marks.members(DIRTY_KEY) == {code}


async def test_the_bulk_clear_receipt_names_the_rows_it_recomputed(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批量撤销回执包含同步重算的行数说明。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    await create_column(
        app_client,
        table["id"],
        key="两倍温度",
        source="formula",
        formula="{温度} * 2",
    )
    await create_record(
        app_client, str(table["id"]), ts=MOMENT, values={"温度": 25}
    )

    response = await app_client.post(
        f"/api/v1/platform/dataset-tables/{table['id']}/overrides:clear",
        json={"column_keys": ["温度"]},
    )

    outcome = data_of(response)
    assert (outcome["cleared_rows"], outcome["recomputed"]) == (1, 1)
    assert "重算 1 行" in response.json()["message"]

"""验证台账数据行的录入、编辑、删除、分页与脏标记契约。"""

from datetime import datetime
from typing import Any
from uuid import UUID

import httpx
import pytest
from conftest import AppContext
from sqlalchemy.ext.asyncio import AsyncSession
from unit.dataset_fakes import FakeSetSink

from integration.dataset_helpers import (
    DIRTY_KEY,
    HTTP_BAD_REQUEST,
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NOT_FOUND,
    TABLES,
    code_of,
    create_column,
    create_record,
    create_table,
    data_of,
    record_url,
    records_url,
)
from lib.utils.ids import uuid7
from platform_server.apps.dataset.crud import record_crud
from platform_server.apps.dataset.models import DatasetRecord

pytestmark = pytest.mark.requires_postgres

RECORD_NOT_FOUND = 41207  # 记录未找到错误码
RECORD_INVALID = 41213  # 记录校验失败错误码
RECORD_AMBIGUOUS = 41214  # 记录定位歧义错误码
# 测试用点位节点键
NODE_KEY = "0192f0c0-0000-7000-8000-00000000abcd:outlet_temp"
FIRST_MOMENT = "2026-08-23T10:00:00.000Z"  # 首条测试记录时刻
SECOND_MOMENT = "2026-08-23T11:00:00.000Z"  # 第二条测试记录时刻
LEGACY_STAMP = "2026-08-23T10:00:00.123Z"  # 毫秒精度兼容时间戳
MICROSECOND_STAMP = "2026-08-23T10:00:00.123456Z"  # 微秒精度时间戳


async def seed_table(client: httpx.AsyncClient, **column: Any) -> str:
    """创建带有一列的测试台账并返回其标识。Args: client, column。"""
    table = await create_table(client)
    await create_column(client, table["id"], **column)
    return str(table["id"])


async def test_a_new_record_carries_a_location_header(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建记录成功并返回资源定位响应头。Args: app_client。"""
    table_id = await seed_table(app_client)

    response = await app_client.post(
        records_url(table_id), json={"ts": FIRST_MOMENT, "values": {"产量": 7}}
    )

    assert response.status_code == HTTP_CREATED
    created = data_of(response)
    assert response.headers["Location"] == (
        f"{TABLES}/{table_id}/records/{created['record']['row_id']}"
    )


async def test_a_manual_value_lands_in_the_row(
    app_client: httpx.AsyncClient,
) -> None:
    """验证人工录入值正确写入记录并标记来源。Args: app_client。"""
    table_id = await seed_table(app_client)

    created = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"产量": 7}
    )

    assert created["record"]["values"] == {"产量": 7.0}
    assert created["record"]["overrides"] is None
    assert created["record"]["source"] == "manual"


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
async def test_millisecond_timestamp_can_locate_microsecond_record(
    app_client: httpx.AsyncClient,
    method: str,
) -> None:
    """验证毫秒时间戳可兼容定位微秒精度记录。Args: app_client, method。"""
    table_id = await seed_table(app_client)
    receipt = await create_record(
        app_client, table_id, ts=MICROSECOND_STAMP, values={"产量": 7}
    )
    record = receipt["record"]
    assert record["ts"] == LEGACY_STAMP
    payload = (
        {"json": {"ts": record["ts"], "values": {"产量": 8}}}
        if method == "PATCH"
        else {}
    )

    response = await app_client.request(
        method,
        record_url(table_id, record["row_id"]),
        params={"ts": record["ts"]},
        **payload,
    )

    assert response.status_code == 200, response.text
    if method == "PATCH":
        saved = data_of(response)["record"]
        assert saved["ts"] == LEGACY_STAMP
        assert saved["locator_ts"] == MICROSECOND_STAMP


async def test_exact_locator_distinguishes_rows_in_one_millisecond(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证精确时间定位符可区分同一毫秒内的多条记录。

    Args: app_client, db_session。
    """
    table_id = await seed_table(app_client)
    receipt = await create_record(
        app_client, table_id, ts=LEGACY_STAMP, values={"产量": 7}
    )
    first = receipt["record"]
    record_crud.add(
        db_session,
        DatasetRecord(
            table_id=UUID(table_id),
            row_id=UUID(first["row_id"]),
            ts=datetime.fromisoformat(MICROSECOND_STAMP),
            values_json={"产量": 11},
            source="manual",
        ),
    )
    await db_session.flush()
    url = record_url(table_id, first["row_id"])
    legacy = await app_client.delete(url, params={"ts": LEGACY_STAMP})
    assert (legacy.status_code, code_of(legacy)) == (
        HTTP_CONFLICT,
        RECORD_AMBIGUOUS,
    )

    saved = await app_client.patch(
        url,
        params={"locator_ts": first["locator_ts"]},
        json={"values": {"产量": 8}},
    )
    assert saved.status_code == 200
    deleted = await app_client.delete(
        url, params={"locator_ts": MICROSECOND_STAMP}
    )
    assert deleted.status_code == 200
    listing = data_of(await app_client.get(records_url(table_id)))["items"]
    assert [(row["locator_ts"], row["values"]) for row in listing] == [
        (first["locator_ts"], {"产量": 8.0}),
    ]


async def test_a_point_column_value_is_recorded_as_a_correction(
    app_client: httpx.AsyncClient,
) -> None:
    """验证录入点位汇总列值时记录为人工修正。Args: app_client。"""
    table_id = await seed_table(
        app_client, key="温度", source="point", node_key=NODE_KEY
    )

    created = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"温度": 25}
    )

    record = created["record"]
    assert record["values"] == {"温度": 25.0}
    assert record["overrides"]["温度"]["value"] == 25.0
    assert record["overrides"]["温度"]["by_name"] == "测试员"


async def test_a_formula_column_cannot_be_written_by_hand(
    app_client: httpx.AsyncClient,
) -> None:
    """验证人工提交的公式列值会被忽略并按公式计算。Args: app_client。"""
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
        app_client,
        str(table["id"]),
        ts=FIRST_MOMENT,
        values={"产量": 3, "双倍": 999},
    )

    assert created["record"]["computed"] == {"双倍": 6.0}
    assert "双倍" not in created["record"]["values"]


async def test_a_required_column_left_empty_is_a_client_error(
    app_client: httpx.AsyncClient,
) -> None:
    """验证必填列缺失时返回校验错误。Args: app_client。"""
    table_id = await seed_table(app_client, key="产量", is_required=True)

    response = await app_client.post(
        records_url(table_id), json={"ts": FIRST_MOMENT, "values": {}}
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == RECORD_INVALID


async def test_a_row_without_a_single_value_is_a_client_error(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未填写任何有效值的空记录会被拒绝。Args: app_client。"""
    table_id = await seed_table(app_client)

    response = await app_client.post(
        records_url(table_id), json={"ts": FIRST_MOMENT, "values": {"产量": ""}}
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == RECORD_INVALID


async def test_a_default_value_is_enough_to_make_a_row(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列默认值足以生成有效记录。Args: app_client。"""
    table_id = await seed_table(app_client, default_value=3)

    created = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={}
    )

    assert created["record"]["values"] == {"产量": 3.0}


async def test_editing_one_column_keeps_the_collected_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证编辑单列时保留其他列的现有值与修正信息。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    created = await create_record(
        app_client,
        str(table["id"]),
        ts=FIRST_MOMENT,
        values={"产量": 3, "温度": 25},
    )
    row_id = created["record"]["row_id"]

    response = await app_client.patch(
        record_url(str(table["id"]), row_id, FIRST_MOMENT),
        json={"values": {"产量": 8}},
    )

    record = data_of(response)["record"]
    assert record["values"] == {"产量": 8.0, "温度": 25.0}
    assert record["overrides"]["温度"]["value"] == 25.0


async def test_partial_edit_keeps_omitted_required_manual_values(
    app_client: httpx.AsyncClient,
) -> None:
    """验证局部编辑保留未提交的必填列值并允许清空非必填列。Args: app_client。"""
    table = await create_table(app_client)
    table_id = str(table["id"])
    await create_column(app_client, table_id, key="产量", is_required=True)
    await create_column(app_client, table_id, key="水量")
    before = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"产量": 30, "水量": 12}
    )
    target = record_url(table_id, before["record"]["row_id"], FIRST_MOMENT)

    changed = await app_client.patch(target, json={"values": {"水量": 18}})
    assert changed.status_code == 200, changed.text
    assert data_of(changed)["record"]["values"] == {"产量": 30, "水量": 18}

    cleared = await app_client.patch(target, json={"values": {"水量": None}})
    assert cleared.status_code == 200, cleared.text
    assert data_of(cleared)["record"]["values"] == {"产量": 30, "水量": None}


async def test_explicit_null_cannot_clear_a_required_manual_value(
    app_client: httpx.AsyncClient,
) -> None:
    """验证显式传入空值无法清空必填人工列。Args: app_client。"""
    table_id = await seed_table(app_client, key="产量", is_required=True)
    before = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"产量": 30}
    )
    target = record_url(table_id, before["record"]["row_id"], FIRST_MOMENT)

    rejected = await app_client.patch(target, json={"values": {"产量": None}})
    assert rejected.status_code == HTTP_BAD_REQUEST
    assert code_of(rejected) == RECORD_INVALID
    assert rejected.json()["details"][0]["field"] == "values[产量]"


async def test_changing_the_data_time_keeps_the_row_identity(
    app_client: httpx.AsyncClient,
) -> None:
    """验证修改记录数据时间时保留行标识与录入署名。Args: app_client。"""
    table_id = await seed_table(app_client)
    created = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"产量": 3}
    )
    row_id = created["record"]["row_id"]

    response = await app_client.patch(
        record_url(table_id, row_id, FIRST_MOMENT),
        json={"ts": SECOND_MOMENT, "values": {}},
    )

    moved = data_of(response)["record"]
    assert moved["row_id"] == row_id
    assert moved["ts"] == SECOND_MOMENT
    assert moved["created_by_name"] == "测试员"
    assert moved["values"] == {"产量": 3.0}


async def test_the_row_is_gone_from_its_old_partition_after_a_move(
    app_client: httpx.AsyncClient,
) -> None:
    """验证修改数据时间后列表中不再保留旧时刻记录。Args: app_client。"""
    table_id = await seed_table(app_client)
    created = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"产量": 3}
    )
    row_id = created["record"]["row_id"]
    await app_client.patch(
        record_url(table_id, row_id, FIRST_MOMENT),
        json={"ts": SECOND_MOMENT, "values": {}},
    )

    listed = data_of(await app_client.get(records_url(table_id)))

    assert [item["ts"] for item in listed["items"]] == [SECOND_MOMENT]


async def test_a_missing_row_is_a_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证编辑不存在的记录返回未找到错误码。Args: app_client。"""
    table_id = await seed_table(app_client)

    response = await app_client.patch(
        record_url(table_id, str(uuid7())), json={"values": {}}
    )

    assert response.status_code == HTTP_NOT_FOUND
    assert code_of(response) == RECORD_NOT_FOUND


async def test_deleting_a_row_reports_the_deleted_identity(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除记录后返回被删除的行标识。Args: app_client。"""
    table_id = await seed_table(app_client)
    created = await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"产量": 3}
    )
    row_id = created["record"]["row_id"]

    response = await app_client.delete(
        record_url(table_id, row_id, FIRST_MOMENT)
    )

    assert data_of(response)["deleted_row_id"] == row_id


async def test_records_come_back_newest_first(
    app_client: httpx.AsyncClient,
) -> None:
    """验证记录列表默认按数据时间倒序返回。Args: app_client。"""
    table_id = await seed_table(app_client)
    await create_record(
        app_client, table_id, ts=FIRST_MOMENT, values={"产量": 1}
    )
    await create_record(
        app_client, table_id, ts=SECOND_MOMENT, values={"产量": 2}
    )

    listed = data_of(await app_client.get(records_url(table_id)))

    assert [item["ts"] for item in listed["items"]] == [
        SECOND_MOMENT,
        FIRST_MOMENT,
    ]


async def test_the_cursor_walks_the_whole_table_without_repeats(
    app_client: httpx.AsyncClient,
) -> None:
    """验证游标分页可无重复无遗漏地遍历全部记录。Args: app_client。"""
    table_id = await seed_table(app_client)
    moments = [f"2026-08-23T1{hour}:00:00.000Z" for hour in range(5)]
    for moment in moments:
        await create_record(app_client, table_id, ts=moment, values={"产量": 1})

    seen: list[str] = []
    after: str | None = None
    while True:
        query = "" if after is None else f"&after={after}"
        page = data_of(
            await app_client.get(f"{records_url(table_id)}?limit=2{query}")
        )
        seen.extend(item["ts"] for item in page["items"])
        after = page["next"]
        if after is None:
            break

    assert sorted(seen) == sorted(moments)
    assert len(seen) == len(set(seen))


async def test_the_cursor_does_not_lose_a_row_of_the_same_millisecond(
    app_client: httpx.AsyncClient,
) -> None:
    """验证游标翻页不会遗漏同一毫秒内的微秒差异记录。Args: app_client。"""
    table_id = await seed_table(app_client)
    moments = ["2026-08-23T10:00:00.000100Z", "2026-08-23T10:00:00.000900Z"]
    for moment in moments:
        await create_record(app_client, table_id, ts=moment, values={"产量": 1})

    first = data_of(await app_client.get(f"{records_url(table_id)}?limit=1"))
    second = data_of(
        await app_client.get(
            f"{records_url(table_id)}?limit=1&after={first['next']}"
        )
    )

    rows = {item["row_id"] for item in [*first["items"], *second["items"]]}
    assert len(rows) == len(moments)


async def test_exactly_one_page_of_rows_is_not_reported_as_more(
    app_client: httpx.AsyncClient,
) -> None:
    """验证记录数恰好等于分页上限时不误报还有下一页。Args: app_client。"""
    table_id = await seed_table(app_client)
    for moment in (FIRST_MOMENT, SECOND_MOMENT):
        await create_record(app_client, table_id, ts=moment, values={"产量": 1})

    page = data_of(await app_client.get(f"{records_url(table_id)}?limit=2"))

    assert page["has_more"] is False
    assert page["next"] is None


async def test_a_time_filter_narrows_the_listing(
    app_client: httpx.AsyncClient,
) -> None:
    """验证起始时间筛选参数正确收窄列表结果。Args: app_client。"""
    table_id = await seed_table(app_client)
    for moment in (FIRST_MOMENT, SECOND_MOMENT):
        await create_record(app_client, table_id, ts=moment, values={"产量": 1})

    page = data_of(
        await app_client.get(f"{records_url(table_id)}?since={SECOND_MOMENT}")
    )

    assert [item["ts"] for item in page["items"]] == [SECOND_MOMENT]


async def test_a_malformed_time_filter_is_rejected_not_ignored(
    app_client: httpx.AsyncClient,
) -> None:
    """验证非法时间筛选参数返回请求错误而非被忽略。Args: app_client。"""
    table_id = await seed_table(app_client)

    response = await app_client.get(f"{records_url(table_id)}?since=昨天")

    assert response.status_code == HTTP_BAD_REQUEST


async def test_writing_a_record_marks_the_table_dirty_after_it_commits(
    app_client: httpx.AsyncClient, dirty_marks: FakeSetSink
) -> None:
    """验证记录写入成功后将所属台账标记为脏。Args: app_client, dirty_marks。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    assert dirty_marks.members(DIRTY_KEY) == set()

    await create_record(
        app_client, str(table["id"]), ts=FIRST_MOMENT, values={"产量": 1}
    )

    assert dirty_marks.members(DIRTY_KEY) == {table["code"]}


async def test_a_rejected_write_never_marks_the_table_dirty(
    app_context: AppContext, dirty_marks: FakeSetSink
) -> None:
    """验证被拒绝的记录写入不会留下脏标记。Args: app_context, dirty_marks。"""
    client = app_context.client
    table = await create_table(client)
    await create_column(client, table["id"], key="产量", is_required=True)

    await client.post(records_url(str(table["id"])), json={"values": {}})

    assert dirty_marks.members(DIRTY_KEY) == set()

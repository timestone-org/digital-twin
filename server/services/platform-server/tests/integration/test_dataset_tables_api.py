"""验证台账创建、查询、更新、删除与引用保护等接口契约。"""

import uuid
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
from conftest import AppContext
from sqlalchemy.ext.asyncio import AsyncSession

from integration.dataset_helpers import (
    HTTP_BAD_REQUEST,
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    TABLES,
    code_of,
    create_column,
    create_table,
    data_of,
    table_body,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from platform_server.apps.dataset.crud import record_crud, table_crud
from platform_server.apps.dataset.models import DatasetRecord

pytestmark = pytest.mark.requires_postgres

TABLE_CODE_TAKEN = 41203  # 台账编码冲突错误码
TABLE_NOT_EMPTY = 41205  # 台账非空禁止删除错误码


async def _seed_record(session: AsyncSession, table_id: str) -> None:
    """向指定台账写入一条测试记录。Args: session, table_id。"""
    session.add(
        DatasetRecord(
            table_id=uuid.UUID(table_id),
            ts=utcnow(),
            row_id=uuid7(),
            values_json={"产量": 12},
            source="manual",
        )
    )
    await session.commit()


async def test_a_new_table_is_created_with_a_location_header(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建台账返回 201、Location 头与初始空列。Args: app_client。"""
    response = await app_client.post(TABLES, json=table_body())

    assert response.status_code == HTTP_CREATED
    created = data_of(response)
    assert response.headers["Location"] == f"{TABLES}/{created['id']}"
    assert created["code"] == "shift_output"
    assert created["columns"] == []


async def test_a_new_table_defaults_to_manual_collection_and_no_retention(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建台账默认为手动采集且永久保留。Args: app_client。"""
    created = await create_table(app_client)

    assert created["collect_mode"] == "manual"
    assert created["retention_days"] is None
    assert created["last_collected_ts"] is None


async def test_a_duplicate_code_is_a_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复台账编码返回冲突错误。Args: app_client。"""
    await create_table(app_client)

    response = await app_client.post(TABLES, json=table_body())

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == TABLE_CODE_TAKEN


async def test_the_same_idempotency_key_creates_one_table(
    app_client: httpx.AsyncClient,
) -> None:
    """验证相同幂等键重复创建台账返回同一资源。Args: app_client。"""
    headers = {"Idempotency-Key": "once"}
    first = await app_client.post(TABLES, json=table_body(), headers=headers)
    second = await app_client.post(TABLES, json=table_body(), headers=headers)

    assert second.status_code == HTTP_CREATED
    assert data_of(first)["id"] == data_of(second)["id"]


async def test_the_listing_filters_by_keyword(
    app_client: httpx.AsyncClient,
) -> None:
    """验证台账列表接口支持按关键字筛选。Args: app_client。"""
    await create_table(app_client, code="energy", name="用电台账")
    await create_table(app_client, code="water", name="用水台账")

    response = await app_client.get(TABLES, params={"q": "用电"})

    assert [item["code"] for item in data_of(response)["items"]] == ["energy"]


async def test_the_listing_counts_the_columns_of_each_table(
    app_client: httpx.AsyncClient,
) -> None:
    """验证台账列表返回每张表的列数统计。Args: app_client。"""
    table = await create_table(app_client)
    await app_client.post(
        f"{TABLES}/{table['id']}/columns",
        json={"key": "产量", "name": "产量"},
    )

    response = await app_client.get(TABLES)

    assert [item["column_count"] for item in data_of(response)["items"]] == [1]


async def test_a_keyword_matching_nothing_yields_an_empty_page(
    app_client: httpx.AsyncClient,
) -> None:
    """验证无匹配关键字时台账列表返回空分页。Args: app_client。"""
    await create_table(app_client)

    response = await app_client.get(TABLES, params={"q": "对不上的关键字"})

    assert data_of(response)["items"] == []
    assert data_of(response)["total"] == 0


async def test_the_detail_carries_the_column_definitions(
    app_client: httpx.AsyncClient,
) -> None:
    """验证台账详情接口包含列定义及列数。Args: app_client。"""
    table = await create_table(app_client)
    await app_client.post(
        f"{TABLES}/{table['id']}/columns",
        json={"key": "产量", "name": "产量"},
    )

    response = await app_client.get(f"{TABLES}/{table['id']}")

    detail = data_of(response)
    assert [column["key"] for column in detail["columns"]] == ["产量"]
    assert detail["column_count"] == 1


async def test_an_unknown_table_is_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的台账返回 404。Args: app_client。"""
    response = await app_client.get(f"{TABLES}/{uuid7()}")

    assert response.status_code == HTTP_NOT_FOUND


async def test_updating_a_table_leaves_the_untouched_fields_alone(
    app_client: httpx.AsyncClient,
) -> None:
    """验证局部更新台账保留未传入字段。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.patch(
        f"{TABLES}/{table['id']}", json={"name": "改过的名字"}
    )

    updated = data_of(response)
    assert updated["name"] == "改过的名字"
    assert updated["code"] == table["code"]


async def test_the_code_cannot_be_changed_through_the_update_payload(
    app_client: httpx.AsyncClient,
) -> None:
    """验证更新台账时拒绝修改编码字段。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.patch(
        f"{TABLES}/{table['id']}", json={"code": "another"}
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_an_explicit_null_on_a_not_null_field_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证将必填字段显式更新为空会被拒绝。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.patch(
        f"{TABLES}/{table['id']}", json={"name": None}
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_an_explicit_null_clears_the_retention(
    app_client: httpx.AsyncClient,
) -> None:
    """验证显式传空可清除台账保留天数。Args: app_client。"""
    table = await create_table(app_client, retention_days=30)

    response = await app_client.patch(
        f"{TABLES}/{table['id']}", json={"retention_days": None}
    )

    assert data_of(response)["retention_days"] is None


async def test_an_empty_table_is_deleted_without_force(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空台账无需强制参数即可删除。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.delete(f"{TABLES}/{table['id']}")

    assert response.status_code == HTTP_NO_CONTENT
    assert (
        await app_client.get(f"{TABLES}/{table['id']}")
    ).status_code == HTTP_NOT_FOUND


async def test_a_table_holding_records_refuses_to_be_deleted(
    app_context: AppContext,
) -> None:
    """验证包含历史记录的台账默认拒绝删除并提示原因。Args: app_context。"""
    table = await create_table(app_context.client)
    await _seed_record(app_context.session, table["id"])

    response = await app_context.client.delete(f"{TABLES}/{table['id']}")

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == TABLE_NOT_EMPTY
    assert _detail_messages(response) == ["历史数据会被一并删除"]


@pytest.mark.parametrize(
    "expression",
    [
        "{shift_output.产量}",
        "SUM_OVER({shift_output.产量}, '1d')",
        "MAX_ALL({shift_output.产量})",
    ],
)
async def test_deleting_a_table_names_external_formula_columns(
    app_client: httpx.AsyncClient, expression: str
) -> None:
    """验证删除被引用台账时列出外部公式列且支持强制删除。

    Args: app_client, expression。
    """
    source = await create_table(app_client)
    await create_column(app_client, source["id"])
    consumer = await create_table(app_client, code="plant", name="全厂汇总")
    await create_column(
        app_client,
        consumer["id"],
        key="total",
        name="总产量",
        source="formula",
        formula=expression,
    )
    url = f"{TABLES}/{source['id']}"
    response = await app_client.delete(url)

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == 41209
    detail = response.json()["details"]
    assert [item["field"] for item in detail] == ["columns[plant.total]"]
    assert "全厂汇总" in detail[0]["message"]
    assert "总产量" in detail[0]["message"]
    assert (await app_client.get(url)).is_success
    assert (
        await app_client.delete(url, params={"force": "true"})
    ).status_code == HTTP_NO_CONTENT
    surviving = data_of(await app_client.get(f"{TABLES}/{consumer['id']}"))
    assert surviving["columns"][0]["formula"] == expression


async def test_deleting_a_linked_table_also_reports_its_history(
    app_context: AppContext,
) -> None:
    """验证删除有历史记录且被公式引用的台账时同时上报两项原因。

    Args: app_context。
    """
    client = app_context.client
    source = await create_table(client)
    await create_column(client, source["id"])
    await _seed_record(app_context.session, source["id"])
    other = await create_table(client, code="plant", name="成品表")
    await create_column(
        client,
        other["id"],
        key="total",
        name="合计",
        source="formula",
        formula="{shift_output.产量} + MAX_ALL({shift_output.产量})",
    )

    response = await client.delete(f"{TABLES}/{source['id']}")

    assert code_of(response) == 41209
    assert [d["field"] for d in response.json()["details"]] == [
        "records",
        "columns[plant.total]",
    ]
    assert "历史数据" in _detail_messages(response)[0]
    assert await _record_count(app_context.session, source["id"]) == 1


async def test_deleting_a_table_ignores_another_tables_similar_code(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除台账时不会误判前缀相似的其他台账引用。Args: app_client。"""
    source = await create_table(app_client, code="plant_a")
    other = await create_table(app_client, code="plant_ab")
    await create_column(app_client, other["id"])
    await create_column(
        app_client,
        other["id"],
        key="own",
        name="本表合计",
        source="formula",
        formula="MAX_ALL({plant_ab.产量})",
    )
    response = await app_client.delete(f"{TABLES}/{source['id']}")

    assert response.status_code == HTTP_NO_CONTENT


async def test_force_deletes_the_table_together_with_its_records(
    app_context: AppContext,
) -> None:
    """验证强制删除台账时会同步清除名下全部记录。Args: app_context。"""
    table = await create_table(app_context.client)
    await _seed_record(app_context.session, table["id"])

    response = await app_context.client.delete(
        f"{TABLES}/{table['id']}", params={"force": "true"}
    )

    assert response.status_code == HTTP_NO_CONTENT
    assert await _record_count(app_context.session, table["id"]) == 0


def _detail_messages(response: httpx.Response) -> list[str]:
    """提取错误响应中的字段级说明文案。Args: response。"""
    details: list[dict[str, Any]] = response.json()["details"]
    return [item["message"] for item in details]


async def _record_count(session: AsyncSession, table_id: str) -> int:
    """统计指定台账当前剩余的记录数。Args: session, table_id。"""
    return await record_crud.count_by_table(session, uuid.UUID(table_id))


async def test_a_dotted_code_is_refused_because_no_formula_could_reach_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证拒绝创建包含点号的台账编码。Args: app_client。"""
    response = await app_client.post(
        TABLES, json=table_body(code="plant.energy")
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_a_retention_beyond_a_century_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建和更新台账均拒绝超大保留天数。Args: app_client。"""
    created = await app_client.post(
        TABLES, json=table_body(retention_days=1_000_000)
    )
    table = await create_table(app_client, code="kept")
    updated = await app_client.patch(
        f"{TABLES}/{table['id']}", json={"retention_days": 1_000_000}
    )

    assert created.status_code == HTTP_BAD_REQUEST
    assert updated.status_code == HTTP_BAD_REQUEST


async def test_a_code_taken_by_a_concurrent_create_is_still_a_conflict(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证并发创建台账触发唯一约束时仍返回冲突状态。

    Args: app_client, monkeypatch。
    """
    await create_table(app_client)
    monkeypatch.setattr(table_crud, "get_by_code", AsyncMock(return_value=None))

    response = await app_client.post(TABLES, json=table_body())

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == TABLE_CODE_TAKEN

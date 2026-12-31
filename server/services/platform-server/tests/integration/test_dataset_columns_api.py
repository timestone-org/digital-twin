"""台账列管理端点集成测试。

验证列创建、更新、删除、重排、键校验、引用保护及并发唯一性契约。
"""

from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
from conftest import AppContext

from integration.dataset_helpers import (
    HTTP_BAD_REQUEST,
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    TABLES,
    code_of,
    column_body,
    columns_url,
    create_column,
    create_table,
    data_of,
)
from lib.utils.ids import uuid7
from platform_server.apps.dataset.crud import column_crud

pytestmark = pytest.mark.requires_postgres

COLUMN_KEY_TAKEN = 41204  # 列键重复错误码
COLUMN_IN_USE = 41206  # 列被引用冲突错误码
COLUMN_INVALID = 41211  # 列配置无效错误码
NODE_KEY = "0192f0c0-0000-7000-8000-00000000abcd:outlet_temp"  # 示例点位键


async def test_a_new_column_is_created_with_a_location_header(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建列后返回新建资源地址。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.post(
        columns_url(table["id"]), json=column_body()
    )

    assert response.status_code == HTTP_CREATED
    created = data_of(response)
    assert response.headers["Location"] == (
        f"{TABLES}/{table['id']}/columns/{created['id']}"
    )


async def test_a_new_column_defaults_to_a_manual_number_column(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建列的默认来源、数据类型与汇总方式。Args: app_client。"""
    table = await create_table(app_client)

    created = await create_column(app_client, table["id"])

    assert created["source"] == "manual"
    assert created["data_type"] == "number"
    assert created["agg"] == "avg"
    assert created["formula_deps"] is None


async def test_columns_without_an_order_are_appended(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未指定顺序时新建列按追加顺序编号。Args: app_client。"""
    table = await create_table(app_client)

    first = await create_column(app_client, table["id"], key="甲")
    second = await create_column(app_client, table["id"], key="乙")

    assert [first["order_index"], second["order_index"]] == [0, 1]


async def test_an_explicit_order_index_is_honoured(
    app_client: httpx.AsyncClient,
) -> None:
    """验证显式指定的列顺序值会被保留。Args: app_client。"""
    table = await create_table(app_client)

    created = await create_column(app_client, table["id"], order_index=7)

    assert created["order_index"] == 7


async def test_updating_a_column_leaves_the_untouched_fields_alone(
    app_client: httpx.AsyncClient,
) -> None:
    """验证部分更新列属性不会改动未提交字段。Args: app_client。"""
    table = await create_table(app_client)
    column = await create_column(app_client, table["id"])

    response = await app_client.patch(
        f"{columns_url(table['id'])}/{column['id']}",
        json={"name": "改过的名字", "unit": "吨"},
    )

    updated = data_of(response)
    assert (updated["name"], updated["unit"]) == ("改过的名字", "吨")
    assert updated["key"] == column["key"]
    assert updated["source"] == column["source"]


async def test_an_explicit_null_clears_the_unit(
    app_client: httpx.AsyncClient,
) -> None:
    """验证显式传入空值可以清空列单位。Args: app_client。"""
    table = await create_table(app_client)
    column = await create_column(app_client, table["id"], unit="吨")

    response = await app_client.patch(
        f"{columns_url(table['id'])}/{column['id']}", json={"unit": None}
    )

    assert data_of(response)["unit"] is None


async def test_a_duplicate_key_in_the_same_table_is_a_conflict(
    app_client: httpx.AsyncClient,
) -> None:
    """验证同一台账内重复创建相同列键会被拒绝。Args: app_client。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"])

    response = await app_client.post(
        columns_url(table["id"]), json=column_body()
    )

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == COLUMN_KEY_TAKEN


async def test_the_same_key_is_free_again_in_another_table(
    app_client: httpx.AsyncClient,
) -> None:
    """验证不同台账之间可以使用相同列键。Args: app_client。"""
    first = await create_table(app_client, code="one")
    second = await create_table(app_client, code="two")
    await create_column(app_client, first["id"])

    created = await create_column(app_client, second["id"])

    assert created["key"] == "产量"


@pytest.mark.parametrize(
    "key",
    ["有 空格", "带.点", "带:冒号", "带(括号)", "带{花括号}", "带[方括号]"],
)
async def test_a_key_carrying_a_formula_token_is_rejected(
    app_client: httpx.AsyncClient, key: str
) -> None:
    """验证包含公式语法记号的列键会被拒绝。Args: app_client, key。"""
    table = await create_table(app_client)

    response = await app_client.post(
        columns_url(table["id"]), json=column_body(key=key)
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_a_chinese_key_is_accepted(
    app_client: httpx.AsyncClient,
) -> None:
    """验证合法的中文列键允许创建。Args: app_client。"""
    table = await create_table(app_client)

    created = await create_column(app_client, table["id"], key="进水量")

    assert created["key"] == "进水量"


async def test_a_point_column_must_bind_a_point(
    app_client: httpx.AsyncClient,
) -> None:
    """验证创建点位列时必须提供点位绑定。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.post(
        columns_url(table["id"]), json=column_body(source="point")
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == COLUMN_INVALID


async def test_a_malformed_node_key_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证格式无效的点位键会被拒绝。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.post(
        columns_url(table["id"]),
        json=column_body(source="point", node_key="没有冒号"),
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == COLUMN_INVALID


async def test_a_point_column_keeps_its_aggregation(
    app_client: httpx.AsyncClient,
) -> None:
    """验证点位列会保存指定的聚合方式与绑定键。Args: app_client。"""
    table = await create_table(app_client)

    created = await create_column(
        app_client,
        table["id"],
        source="point",
        node_key=NODE_KEY,
        agg="delta",
    )

    assert created["agg"] == "delta"
    assert created["node_key"] == NODE_KEY


async def test_switching_a_column_to_point_without_a_key_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列来源切换为点位时缺少绑定键会被拒绝。Args: app_client。"""
    table = await create_table(app_client)
    column = await create_column(app_client, table["id"])

    response = await app_client.patch(
        f"{columns_url(table['id'])}/{column['id']}",
        json={"source": "point"},
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == COLUMN_INVALID


async def test_the_key_cannot_be_changed_through_the_update_payload(
    app_client: httpx.AsyncClient,
) -> None:
    """验证更新请求不允许修改既有列键。Args: app_client。"""
    table = await create_table(app_client)
    column = await create_column(app_client, table["id"])

    response = await app_client.patch(
        f"{columns_url(table['id'])}/{column['id']}", json={"key": "别的"}
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_a_column_of_another_table_is_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证跨台账修改列返回未找到状态。Args: app_client。"""
    first = await create_table(app_client, code="one")
    second = await create_table(app_client, code="two")
    column = await create_column(app_client, first["id"])

    response = await app_client.patch(
        f"{columns_url(second['id'])}/{column['id']}", json={"name": "改名"}
    )

    assert response.status_code == HTTP_NOT_FOUND


async def test_reordering_applies_the_given_order(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重排端点按给定列表顺序更新列顺序。Args: app_client。"""
    table = await create_table(app_client)
    first = await create_column(app_client, table["id"], key="甲")
    second = await create_column(app_client, table["id"], key="乙")

    response = await app_client.post(
        f"{columns_url(table['id'])}:reorder",
        json={"column_ids": [second["id"], first["id"]]},
    )

    assert [item["key"] for item in data_of(response)] == ["乙", "甲"]


async def test_reordering_ignores_ids_outside_the_table(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重排请求会忽略不属于当前台账的列标识。Args: app_client。"""
    table = await create_table(app_client)
    column = await create_column(app_client, table["id"])

    response = await app_client.post(
        f"{columns_url(table['id'])}:reorder",
        json={"column_ids": [str(uuid7()), column["id"]]},
    )

    assert [item["id"] for item in data_of(response)] == [column["id"]]


async def test_a_column_left_out_of_the_reorder_keeps_its_place(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未包含在重排列表中的列保持原位。Args: app_client。"""
    table = await create_table(app_client)
    first = await create_column(app_client, table["id"], key="甲")
    second = await create_column(app_client, table["id"], key="乙")

    await app_client.post(
        f"{columns_url(table['id'])}:reorder",
        json={"column_ids": [first["id"]]},
    )

    listed = data_of(await app_client.get(columns_url(table["id"])))
    assert [item["key"] for item in listed] == ["甲", "乙"]
    assert second["order_index"] == 1


async def test_a_free_column_is_deleted_without_force(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未被公式引用的列可直接删除。Args: app_client。"""
    table = await create_table(app_client)
    column = await create_column(app_client, table["id"])

    response = await app_client.delete(
        f"{columns_url(table['id'])}/{column['id']}"
    )

    assert response.status_code == HTTP_NO_CONTENT
    assert data_of(await app_client.get(columns_url(table["id"]))) == []


async def test_a_referenced_column_refuses_to_be_deleted(
    app_context: AppContext,
) -> None:
    """验证被本表公式引用的列在未强制删除时会返回冲突及引用者。

    Args: app_context。
    """
    table, referenced = await _table_with_a_dependent(app_context)

    response = await app_context.client.delete(
        f"{columns_url(table['id'])}/{referenced['id']}"
    )

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == COLUMN_IN_USE
    assert _detail_fields(response) == ["columns[合计]"]


async def test_force_deletes_a_referenced_column(
    app_context: AppContext,
) -> None:
    """验证强制参数允许删除被引用的列。Args: app_context。"""
    table, referenced = await _table_with_a_dependent(app_context)

    response = await app_context.client.delete(
        f"{columns_url(table['id'])}/{referenced['id']}",
        params={"force": "true"},
    )

    assert response.status_code == HTTP_NO_CONTENT


async def _table_with_a_dependent(
    context: AppContext,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """创建包含被公式引用列的台账并返回台账与被引用列。Args: context。"""
    table = await create_table(context.client)
    referenced = await create_column(context.client, table["id"])
    await create_column(
        context.client,
        table["id"],
        key="合计",
        source="formula",
        formula="{产量} * 2",
    )
    return table, referenced


def _detail_fields(response: httpx.Response) -> list[str]:
    """提取错误响应明细中的字段定位列表。Args: response。"""
    details: list[dict[str, Any]] = response.json()["details"]
    return [item["field"] for item in details]


@pytest.mark.parametrize(
    "formula",
    [
        "{shift_output.产量} * 2",
        "SUM_OVER({shift_output.产量}, '1d')",
        "MAX_ALL({shift_output.产量})",
    ],
)
async def test_a_column_referenced_from_another_table_refuses_to_be_deleted(
    app_context: AppContext, formula: str
) -> None:
    """验证跨表公式引用的列默认禁止删除且支持强制删除。

    Args: app_context, formula。
    """
    source = await create_table(app_context.client)
    referenced = await create_column(app_context.client, source["id"])
    other = await create_table(app_context.client, code="plant", name="全厂")
    await create_column(
        app_context.client,
        other["id"],
        key="引用",
        name="引用",
        source="formula",
        formula=formula,
    )
    url = f"{columns_url(source['id'])}/{referenced['id']}"

    response = await app_context.client.delete(url)

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == COLUMN_IN_USE
    assert _detail_fields(response) == ["columns[plant.引用]"]
    forced = await app_context.client.delete(url, params={"force": "true"})
    assert forced.status_code == HTTP_NO_CONTENT


async def test_a_key_taken_by_a_concurrent_create_is_still_a_conflict(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证并发创建相同列键时会返回冲突错误。Args: app_client, monkeypatch。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"])
    monkeypatch.setattr(
        column_crud, "list_by_table", AsyncMock(return_value=[])
    )

    response = await app_client.post(
        columns_url(table["id"]), json=column_body()
    )

    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == COLUMN_KEY_TAKEN

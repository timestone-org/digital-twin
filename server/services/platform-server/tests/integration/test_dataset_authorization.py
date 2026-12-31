"""台账端点权限码校验测试。

验证查看、结构管理、记录录入、自动值修正与历史回填五档权限互不顶替。
"""

import httpx
import pytest
from conftest import SignHeaders

from integration.dataset_helpers import (
    TABLES,
    columns_url,
    create_column,
    create_record,
    create_table,
    overrides_url,
    records_url,
    table_body,
)
from platform_server.apps.dataset.catalog import (
    DATASET_BACKFILL,
    DATASET_MANAGE,
    DATASET_OVERRIDE,
    DATASET_RECORD_WRITE,
    DATASET_VIEW,
)

pytestmark = pytest.mark.requires_postgres

HTTP_FORBIDDEN = 403  # 权限不足状态码


async def test_reading_tables_needs_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有表管理权限不能读取台账列表。Args: app_client, sign。"""
    response = await app_client.get(TABLES, headers=sign([DATASET_MANAGE]))

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_view_code_alone_cannot_create_a_table(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有查看权限不能创建台账。Args: app_client, sign。"""
    response = await app_client.post(
        TABLES, json=table_body(), headers=sign([DATASET_VIEW])
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_view_code_alone_cannot_delete_a_table(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有查看权限不能删除台账。Args: app_client, sign。"""
    table = await create_table(app_client)

    response = await app_client.delete(
        f"{TABLES}/{table['id']}", headers=sign([DATASET_VIEW])
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_view_code_alone_cannot_reorder_columns(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有查看权限不能重排列顺序。Args: app_client, sign。"""
    table = await create_table(app_client)
    column = await create_column(app_client, table["id"])

    response = await app_client.post(
        f"{columns_url(table['id'])}:reorder",
        json={"column_ids": [column["id"]]},
        headers=sign([DATASET_VIEW]),
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_reading_columns_needs_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有表管理权限不能读取列定义。Args: app_client, sign。"""
    table = await create_table(app_client)

    response = await app_client.get(
        columns_url(table["id"]), headers=sign([DATASET_MANAGE])
    )

    assert response.status_code == HTTP_FORBIDDEN


NODE_KEY = "0192f0c0-0000-7000-8000-00000000abcd:outlet_temp"  # 示例点位键
MOMENT = "2026-08-23T10:00:00.000Z"  # 示例记录时刻


async def test_reading_records_needs_only_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有查看权限即可读取台账记录。Args: app_client, sign。"""
    table = await create_table(app_client)

    response = await app_client.get(
        records_url(str(table["id"])), headers=sign([DATASET_VIEW])
    )

    assert response.status_code == 200


async def test_the_table_manage_code_alone_cannot_enter_a_row(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有表管理权限不能录入记录行。Args: app_client, sign。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")

    response = await app_client.post(
        records_url(str(table["id"])),
        json={"ts": MOMENT, "values": {"产量": 1}},
        headers=sign([DATASET_MANAGE]),
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_record_write_code_alone_cannot_correct_a_point_value(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有记录写权限不能修正点位采集值。Args: app_client, sign。"""
    table = await create_table(app_client)
    await create_column(
        app_client, table["id"], key="温度", source="point", node_key=NODE_KEY
    )
    created = await create_record(app_client, str(table["id"]), ts=MOMENT)

    response = await app_client.put(
        overrides_url(str(table["id"]), created["record"]["row_id"], MOMENT),
        json={"values": {"温度": 25}},
        headers=sign([DATASET_RECORD_WRITE]),
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_override_code_alone_cannot_recompute_the_whole_table(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有修正权限不能触发全表重算。Args: app_client, sign。"""
    table = await create_table(app_client)

    response = await app_client.post(
        f"{TABLES}/{table['id']}:recompute",
        json={},
        headers=sign([DATASET_OVERRIDE]),
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_backfill_code_alone_cannot_delete_a_row(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有回填权限不能删除记录行。Args: app_client, sign。"""
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="产量")
    created = await create_record(
        app_client, str(table["id"]), ts=MOMENT, values={"产量": 1}
    )

    response = await app_client.delete(
        f"{records_url(str(table['id']))}/{created['record']['row_id']}"
        f"?ts={MOMENT}",
        headers=sign([DATASET_BACKFILL]),
    )

    assert response.status_code == HTTP_FORBIDDEN

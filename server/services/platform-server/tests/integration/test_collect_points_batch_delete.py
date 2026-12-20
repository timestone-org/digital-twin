"""验证批量删除点位的原子性、数量上限与单次计划变更通知契约。"""

import httpx
import pytest
from conftest import CollectFakes

from integration.collect_helpers import (
    POINTS,
    create_points,
    create_source,
    envelope,
    payload,
    point_item,
)

pytestmark = pytest.mark.requires_postgres

BATCH_DELETE = f"{POINTS}:batch-delete"  # 批量删除点位接口路径
MISSING_ID = "0192f0c0-0000-7000-8000-0000000b47c4"  # 不存在的测试点位标识


async def remaining_codes(
    client: httpx.AsyncClient, source_id: str
) -> list[str]:
    """这个数据源下还剩哪些点位编码。

    Args: client, source_id。
    """
    listed = await client.get(POINTS, params={"source_id": source_id})
    return [item["code"] for item in payload(listed)["items"]]


async def test_a_whole_selection_goes_in_one_call(
    app_client: httpx.AsyncClient,
) -> None:
    """验证单次调用可删除选中的多个点位。Args: app_client。"""
    source = await create_source(app_client)
    batch = await create_points(
        app_client,
        source["id"],
        point_item("alpha"),
        point_item("beta"),
        point_item("gamma"),
    )
    doomed = [item["id"] for item in batch["items"][:2]]
    response = await app_client.post(BATCH_DELETE, json={"point_ids": doomed})
    assert response.status_code == 204
    assert await remaining_codes(app_client, source["id"]) == ["gamma"]


async def test_the_same_id_twice_deletes_it_once(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复传入同一标识时仅删除一次并正常返回。Args: app_client。"""
    source = await create_source(app_client)
    batch = await create_points(
        app_client, source["id"], point_item("alpha"), point_item("beta")
    )
    doomed = batch["items"][0]["id"]
    response = await app_client.post(
        BATCH_DELETE, json={"point_ids": [doomed, doomed]}
    )
    assert response.status_code == 204
    assert await remaining_codes(app_client, source["id"]) == ["beta"]


async def test_one_missing_id_leaves_the_whole_batch_alone(
    app_client: httpx.AsyncClient,
) -> None:
    """验证批次含不存在标识时返回 404 且保留其余点位。Args: app_client。"""
    source = await create_source(app_client)
    batch = await create_points(
        app_client, source["id"], point_item("alpha"), point_item("beta")
    )
    response = await app_client.post(
        BATCH_DELETE,
        json={"point_ids": [batch["items"][0]["id"], MISSING_ID]},
    )
    assert response.status_code == 404
    assert envelope(response)["code"] == 41102
    assert await remaining_codes(app_client, source["id"]) == ["alpha", "beta"]


async def test_an_empty_selection_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证空选择列表被拒绝并返回 400。Args: app_client。"""
    response = await app_client.post(BATCH_DELETE, json={"point_ids": []})
    assert response.status_code == 400


async def test_a_selection_past_the_batch_limit_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证超过批量上限的删除请求被拒绝并返回 400。Args: app_client。"""
    response = await app_client.post(
        BATCH_DELETE, json={"point_ids": [MISSING_ID] * 201}
    )
    assert response.status_code == 400


async def test_the_whole_batch_broadcasts_one_plan_change(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证批量删除只发布一次计划变更通知。Args: app_client, collect_fakes。"""
    source = await create_source(app_client)
    batch = await create_points(
        app_client, source["id"], point_item("alpha"), point_item("beta")
    )
    collect_fakes.plans.published.clear()
    response = await app_client.post(
        BATCH_DELETE,
        json={"point_ids": [item["id"] for item in batch["items"]]},
    )
    assert response.status_code == 204
    reasons = [item[1]["reason"] for item in collect_fakes.plans.published]
    assert reasons == ["point_changed"]

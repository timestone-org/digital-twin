"""数据源出参里的采集运行态与全部配置点位的实时覆盖数量。"""

import httpx
import pytest
from conftest import CollectFakes

from integration.collect_helpers import (
    SOURCES,
    create_points,
    create_source,
    payload,
    point_item,
)
from platform_server.apps.collect.errors import HistoryUnavailable

pytestmark = pytest.mark.requires_postgres


def state_row(source_id: str, **overrides: object) -> dict[str, object]:
    """一行运行态，列名与只读查询选出的一致。

    Args: source_id, overrides。
    """
    row: dict[str, object] = {
        "source_id": source_id,
        "state": "online",
        "point_count": 4,
        "error_category": None,
        "error_detail": None,
        "leader_instance": "collector-1",
        "updated_at": None,
    }
    row.update(overrides)
    return row


async def test_a_source_the_collector_never_took_reads_as_unknown(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未被接手的数据源运行态返回未知状态。Args: app_client。"""
    created = await create_source(app_client)
    assert created["runtime"]["state"] == "unknown"


async def test_the_runtime_comes_back_on_the_detail(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证数据源详情返回运行态信息。Args: app_client, collect_fakes。"""
    created = await create_source(app_client)
    collect_fakes.history.rows = [state_row(created["id"])]

    response = await app_client.get(f"{SOURCES}/{created['id']}")

    assert response.status_code == 200
    runtime = payload(response)["runtime"]
    assert (runtime["state"], runtime["point_count"]) == ("online", 4)


async def test_the_runtime_comes_back_on_every_row_of_the_list(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证数据源列表每条记录均携带运行态信息。

    Args: app_client, collect_fakes。
    """
    created = await create_source(app_client)
    collect_fakes.history.rows = [
        state_row(created["id"], state="offline", error_category="auth")
    ]

    response = await app_client.get(SOURCES)

    assert response.status_code == 200
    row = payload(response)["items"][0]
    assert (row["runtime"]["state"], row["runtime"]["error_category"]) == (
        "offline",
        "auth",
    )


async def test_an_unreadable_runtime_degrades_instead_of_failing(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证运行态不可读时返回未知状态而不阻断列表查询。

    Args: app_client, collect_fakes。
    """
    await create_source(app_client)
    collect_fakes.history.failure = HistoryUnavailable("库读不了")

    response = await app_client.get(SOURCES)

    assert response.status_code == 200
    assert payload(response)["items"][0]["runtime"]["state"] == "unknown"


async def test_an_empty_source_has_no_realtime_coverage_limit(
    app_client: httpx.AsyncClient,
) -> None:
    """验证无点位数据源的实时覆盖数量为零。Args: app_client。"""
    created = await create_source(app_client)
    assert (created["point_count"], created["live_point_limit"]) == (0, 0)


async def test_realtime_coverage_matches_all_configured_points(
    app_client: httpx.AsyncClient,
) -> None:
    """验证详情、列表与更新接口的实时覆盖数量等于点位总数。Args: app_client。"""
    created = await create_source(app_client)
    await create_points(
        app_client, created["id"], point_item("a"), point_item("b")
    )

    detail = await app_client.get(f"{SOURCES}/{created['id']}")
    listed = await app_client.get(SOURCES)
    updated = await app_client.patch(
        f"{SOURCES}/{created['id']}", json={"name": "实时覆盖源"}
    )

    assert payload(detail)["live_point_limit"] == 2
    row = next(
        item for item in payload(listed)["items"] if item["id"] == created["id"]
    )
    assert row["live_point_limit"] == row["point_count"] == 2
    assert (
        payload(updated)["live_point_limit"]
        == payload(updated)["point_count"]
        == 2
    )

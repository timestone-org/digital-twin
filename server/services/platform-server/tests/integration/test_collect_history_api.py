"""验证点位历史读侧的对外契约，涵盖游标分页、时刻口径与聚合时区回显。"""

import uuid
from datetime import UTC, datetime

import httpx
import pytest
from conftest import CollectFakes

from integration.collect_helpers import HISTORIES, envelope, payload
from platform_server.apps.collect.errors import HistoryUnavailable

pytestmark = pytest.mark.requires_postgres

SOURCE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000f1")  # 测试数据源 ID
NODE_KEY = f"{SOURCE_ID}:outlet_temp"  # 测试点位键
RANGE_START = "2026-08-01T00:00:00Z"  # 默认查询起始时间
RANGE_END = "2026-08-02T00:00:00Z"  # 默认查询结束时间


def archive_row(minute: int, value: float) -> dict[str, object]:
    """构造单条点位历史归档记录。

    Args: minute, value。
    """
    return {
        "source_id": SOURCE_ID,
        "point_code": "outlet_temp",
        "ts": datetime(2026, 8, 1, 0, minute, tzinfo=UTC),
        "value_num": value,
        "value_text": None,
        "quality": "good",
    }


def range_params(**overrides: object) -> dict[str, object]:
    """构造历史查询的默认请求参数。

    Args: overrides。
    """
    params: dict[str, object] = {
        "node_keys": [NODE_KEY],
        "range_start": RANGE_START,
        "range_end": RANGE_END,
    }
    params.update(overrides)
    return params


async def test_a_page_carries_items_and_a_cursor(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证分页查询返回记录列表及下一页游标。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = [archive_row(i, float(i)) for i in range(5)]
    response = await app_client.get(HISTORIES, params=range_params(limit=2))
    assert response.status_code == 200
    page = payload(response)
    assert len(page["items"]) == 2
    assert page["has_more"] is True
    assert page["next"] is not None
    assert page["items"][0]["node_key"] == NODE_KEY
    assert page["items"][0]["quality"] == "good"


async def test_the_last_page_has_no_cursor(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证末页响应不包含后续游标。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = [archive_row(0, 1.0)]
    response = await app_client.get(HISTORIES, params=range_params(limit=10))
    page = payload(response)
    assert page["has_more"] is False
    assert page["next"] is None


async def test_latest_archive_returns_one_row_or_null(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证最新归档接口返回单条记录、空值或拒绝非法键。

    Args: app_client, collect_fakes。
    """
    path = f"{HISTORIES}/latest"
    collect_fakes.history.rows = [archive_row(4, 0.0)]
    found = await app_client.get(path, params={"node_key": NODE_KEY})
    assert found.status_code == 200, found.text
    assert payload(found)["value"] == 0.0
    assert "ORDER BY ts DESC LIMIT 1" in collect_fakes.history.last_sql
    collect_fakes.history.rows = []
    empty = await app_client.get(path, params={"node_key": NODE_KEY})
    assert empty.status_code == 200
    assert empty.json()["data"] is None
    invalid = await app_client.get(path, params={"node_key": "invalid"})
    assert invalid.status_code == 400
    assert invalid.json()["details"][0]["field"] == "node_key"


async def test_a_page_response_has_no_total(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证游标分页响应不包含总数统计字段。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = [archive_row(0, 1.0)]
    response = await app_client.get(HISTORIES, params=range_params())
    assert "total" not in payload(response)


async def test_timestamps_come_back_as_utc_with_a_z(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证历史记录时间戳以 UTC 格式返回。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = [archive_row(30, 21.5)]
    response = await app_client.get(HISTORIES, params=range_params())
    assert payload(response)["items"][0]["ts"] == "2026-08-01T00:30:00.000Z"


async def test_a_naive_moment_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列表查询拒绝缺少时区信息的起始时间。

    Args: app_client。
    """
    response = await app_client.get(
        HISTORIES, params=range_params(range_start="2026-08-01T00:00:00")
    )
    assert response.status_code == 400
    assert envelope(response)["code"] == 41115


async def test_an_inverted_range_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列表查询拒绝结束时间早于起始时间的范围。

    Args: app_client。
    """
    response = await app_client.get(
        HISTORIES,
        params=range_params(range_start=RANGE_END, range_end=RANGE_START),
    )
    assert response.status_code == 400
    assert envelope(response)["details"][0]["field"] == "range_end"


async def test_a_malformed_node_key_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列表查询拒绝格式非法的点位键。

    Args: app_client。
    """
    response = await app_client.get(
        HISTORIES, params=range_params(node_keys=["没有冒号"])
    )
    assert response.status_code == 400
    assert envelope(response)["details"][0]["field"] == "node_keys[0]"


async def test_a_limit_over_the_cap_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列表查询拒绝超过上限的分页大小。

    Args: app_client。
    """
    response = await app_client.get(HISTORIES, params=range_params(limit=999))
    assert response.status_code == 400


async def test_an_unparsable_cursor_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列表查询拒绝无法解析的游标。

    Args: app_client。
    """
    response = await app_client.get(
        HISTORIES, params=range_params(after="不是游标")
    )
    assert response.status_code == 400


async def test_the_archive_is_read_from_the_collect_schema(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证历史读取目标为 collect 归档表。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = [archive_row(0, 1.0)]
    await app_client.get(HISTORIES, params=range_params())
    assert "collect.point_history" in collect_fakes.history.last_sql


async def test_an_aggregate_echoes_the_configured_business_timezone(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证聚合查询默认回显配置的业务时区与聚合方式。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = []
    response = await app_client.post(
        f"{HISTORIES}:aggregate",
        json={
            "node_keys": [NODE_KEY],
            "range_start": RANGE_START,
            "range_end": RANGE_END,
            "interval": "1d",
        },
    )
    assert response.status_code == 200
    result = payload(response)
    assert result["timezone"] == "Asia/Shanghai"
    assert result["aggregate"] == "avg"
    assert "timezone => :bucket_timezone" in collect_fakes.history.last_sql


async def test_an_aggregate_maps_the_buckets(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证聚合响应正确映射时间桶起始时间、数值与样本数。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = [
        {
            "source_id": SOURCE_ID,
            "point_code": "outlet_temp",
            "bucket_start": datetime(2026, 8, 1, tzinfo=UTC),
            "bucket_value": 21.5,
            "sample_count": 60,
        }
    ]
    response = await app_client.post(
        f"{HISTORIES}:aggregate",
        json={
            "node_keys": [NODE_KEY],
            "range_start": RANGE_START,
            "range_end": RANGE_END,
            "interval": "1h",
            "aggregate": "max",
            "timezone": "UTC",
        },
    )
    bucket = payload(response)["items"][0]
    assert bucket["bucket_start"] == "2026-08-01T00:00:00.000Z"
    assert bucket["value"] == 21.5
    assert bucket["sample_count"] == 60


@pytest.mark.parametrize("field", ["range_start", "range_end"])
async def test_an_aggregate_with_a_naive_moment_is_refused(
    app_client: httpx.AsyncClient, field: str
) -> None:
    """验证聚合查询拒绝缺少时区信息的边界时间。

    Args: app_client, field。
    """
    body: dict[str, object] = {
        "node_keys": [NODE_KEY],
        "range_start": RANGE_START,
        "range_end": RANGE_END,
        "interval": "1h",
    }
    body[field] = "2026-08-01T12:00:00"
    response = await app_client.post(f"{HISTORIES}:aggregate", json=body)
    assert response.status_code == 400
    assert envelope(response)["details"][0]["field"] == field


async def test_a_listing_accepts_several_node_keys(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证列表查询支持同时传入多个点位键。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.rows = []
    response = await app_client.get(
        HISTORIES,
        params=range_params(node_keys=[NODE_KEY, f"{SOURCE_ID}:running"]),
    )
    assert response.status_code == 200, response.text


async def test_an_unknown_aggregate_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证聚合查询拒绝不支持的聚合函数名。

    Args: app_client。
    """
    response = await app_client.post(
        f"{HISTORIES}:aggregate",
        json={
            "node_keys": [NODE_KEY],
            "range_start": RANGE_START,
            "range_end": RANGE_END,
            "interval": "1h",
            "aggregate": "median",
        },
    )
    assert response.status_code == 400
    assert envelope(response)["details"][0]["field"] == "aggregate"


async def test_a_malformed_interval_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证聚合查询拒绝格式非法的时间间隔。

    Args: app_client。
    """
    response = await app_client.post(
        f"{HISTORIES}:aggregate",
        json={
            "node_keys": [NODE_KEY],
            "range_start": RANGE_START,
            "range_end": RANGE_END,
            "interval": "一小时",
        },
    )
    assert response.status_code == 400


async def test_a_zero_width_interval_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证聚合查询拒绝零宽度的时间间隔。

    Args: app_client。
    """
    response = await app_client.post(
        f"{HISTORIES}:aggregate",
        json={
            "node_keys": [NODE_KEY],
            "range_start": RANGE_START,
            "range_end": RANGE_END,
            "interval": "0s",
        },
    )
    assert response.status_code == 400
    assert envelope(response)["details"][0]["field"] == "interval"


async def test_an_unknown_timezone_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证聚合查询拒绝未知的时区名称。

    Args: app_client。
    """
    response = await app_client.post(
        f"{HISTORIES}:aggregate",
        json={
            "node_keys": [NODE_KEY],
            "range_start": RANGE_START,
            "range_end": RANGE_END,
            "interval": "1h",
            "timezone": "Asia/Shangahi",
        },
    )
    assert response.status_code == 400
    assert envelope(response)["details"][0]["field"] == "timezone"


async def test_a_bad_aggregate_input_never_reaches_the_archive(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证非法聚合参数在请求校验阶段即被拦截且不触发归档查询。

    Args: app_client, collect_fakes。
    """
    await app_client.post(
        f"{HISTORIES}:aggregate",
        json={
            "node_keys": [NODE_KEY],
            "range_start": RANGE_START,
            "range_end": RANGE_END,
            "interval": "0s",
        },
    )
    assert collect_fakes.history.queries == []


async def test_a_broken_archive_answers_503(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证归档不可用时返回 503 及对应业务错误码。

    Args: app_client, collect_fakes。
    """
    collect_fakes.history.failure = HistoryUnavailable("历史数据暂时读不了")
    response = await app_client.get(HISTORIES, params=range_params())
    assert response.status_code == 503
    assert envelope(response)["code"] == 51103

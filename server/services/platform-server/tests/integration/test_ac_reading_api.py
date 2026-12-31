"""验证空调取数接口的发现、分页、聚合序列与错误处理契约。"""

from collections.abc import Callable
from datetime import datetime
from typing import Protocol

import httpx
import pytest

from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.catalog import AC_VIEW

PREFIX = "/api/v1/platform"  # 平台服务接口前缀
DATASET = "raw_minute"  # 分钟级原始数据集标识
OBJECT = "KTStartData_K01"  # 默认测试数据源对象
MISSING_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 不存在的资源编号
WINDOW = "from=2026-08-12T00:00:00Z&to=2026-08-12T06:00:00Z"  # 默认查询窗

SignHeaders = Callable[..., dict[str, str]]


def source_time(text: str) -> datetime:
    """解析外部数据源格式的本地时间字符串。Args: text。"""
    return datetime.fromisoformat(text)


class FakeSource(Protocol):
    """定义测试用外部数据源替身协议。"""

    columns: dict[str, dict[str, str]]
    captions: list[dict[str, object]]
    samples: list[dict[str, object]]
    buckets: list[dict[str, object]]
    queries: list[tuple[str, dict[str, object]]]
    failure: Exception | None


async def bound_unit(client: httpx.AsyncClient, label: str) -> str:
    """创建测试空调并绑定默认数据源对象。Args: client, label。"""
    workshop = await client.post(
        f"{PREFIX}/workshops", json={"name": f"{label}车间"}
    )
    room = await client.post(
        f"{PREFIX}/rooms",
        json={
            "workshop_id": workshop.json()["data"]["id"],
            "name": f"{label}房",
        },
    )
    unit = await client.post(
        f"{PREFIX}/ac-units",
        json={
            "serial": f"AC-{label}",
            "name": f"{label}机",
            "room_id": room.json()["data"]["id"],
        },
    )
    assert unit.status_code == 201, unit.text
    ac_unit_id = str(unit.json()["data"]["id"])
    bound = await client.put(
        f"{PREFIX}/ac-units/{ac_unit_id}/data-bindings/{DATASET}",
        json={"source_object": OBJECT},
    )
    assert bound.status_code == 200, bound.text
    return ac_unit_id


def sample_row(minute: int, temperature: float | None) -> dict[str, object]:
    """构造测试用原始采样记录。Args: minute, temperature。"""
    return {
        "CT": source_time(f"2026-08-12T08:{minute:02d}:00"),
        "workshop_temp_avg": temperature,
        "fan_frequency": None,
    }


async def test_discovery_filters_by_column_shape_not_by_name(
    app_client: httpx.AsyncClient,
) -> None:
    """验证对象发现按列结构过滤非时序对象。Args: app_client。"""
    response = await app_client.get(
        f"{PREFIX}/ac-datasets/{DATASET}/source-objects"
    )
    assert response.status_code == 200, response.text
    names = [item["name"] for item in response.json()["data"]["items"]]
    assert names == ["KTStartData_K01", "KTStartData_K02", "KTStartData_K03"]


async def test_discovery_strips_the_trailing_carriage_return_from_captions(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证对象发现清理说明文本中的尾随回车符。Args: app_client, ac_source。"""
    ac_source.columns["KTInfo"] = {
        "device_id": "varchar",
        "Caption": "varchar",
    }
    ac_source.captions.append({"device_id": "K01\r", "Caption": "一车间东\r"})
    response = await app_client.get(
        f"{PREFIX}/ac-datasets/{DATASET}/source-objects"
    )
    items = {
        item["name"]: item["caption"]
        for item in response.json()["data"]["items"]
    }
    assert items["KTStartData_K01"] == "一车间东"
    assert items["KTStartData_K02"] is None


async def test_discovery_needs_the_manage_code_not_just_view(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证对象发现需要管理权限而非仅查看权限。Args: app_client, sign。"""
    response = await app_client.get(
        f"{PREFIX}/ac-datasets/{DATASET}/source-objects",
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 403
    assert response.json()["code"] == 40106


async def test_binding_rejects_an_object_absent_from_the_external_source(
    app_client: httpx.AsyncClient,
) -> None:
    """验证绑定拒绝外部不存在的数据源对象。Args: app_client。"""
    unit = await bound_unit(app_client, "缺对象")
    response = await app_client.put(
        f"{PREFIX}/ac-units/{unit}/data-bindings/{DATASET}",
        json={"source_object": "KTStartData_K99"},
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41611


async def test_binding_rejects_an_object_whose_shape_does_not_match(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证绑定拒绝列结构不匹配的数据源对象。Args: app_client, ac_source。"""
    ac_source.columns["06A699"] = {"CT": "datetime", "F1": "float"}
    unit = await bound_unit(app_client, "形状不符")
    response = await app_client.put(
        f"{PREFIX}/ac-units/{unit}/data-bindings/{DATASET}",
        json={"source_object": "06A699"},
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41612


async def test_raw_samples_return_utc_timestamps_and_keep_nulls(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证原始采样返回 UTC 时间戳并保留空值。Args: app_client, ac_source。"""
    ac_source.samples.extend([sample_row(0, 23.5), sample_row(1, None)])
    unit = await bound_unit(app_client, "取数")
    response = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-samples?{WINDOW}"
    )
    assert response.status_code == 200, response.text
    items = response.json()["data"]["items"]
    assert items[0]["ts"] == "2026-08-12T00:00:00.000Z"
    assert items[0]["workshop_temp_avg"] == 23.5
    assert items[1]["workshop_temp_avg"] is None
    assert items[0]["fan_frequency"] is None


async def test_raw_samples_never_report_a_total(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证原始采样分页响应不包含总数。Args: app_client, ac_source。"""
    ac_source.samples.append(sample_row(0, 20.0))
    unit = await bound_unit(app_client, "无总数")
    body = (
        await app_client.get(f"{PREFIX}/ac-units/{unit}/raw-samples?{WINDOW}")
    ).json()
    assert set(body["data"]) == {"items", "next", "has_more"}


async def test_raw_samples_page_forward_without_repeating_a_row(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证原始采样使用游标向后翻页不重复。Args: app_client, ac_source。"""
    ac_source.samples.extend(sample_row(minute, 20.0) for minute in range(3))
    unit = await bound_unit(app_client, "翻页")
    first = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-samples?{WINDOW}&limit=2"
    )
    page = first.json()["data"]
    assert page["has_more"] is True
    assert len(page["items"]) == 2
    second = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-samples?{WINDOW}"
        f"&limit=2&after={page['next']}"
    )
    assert second.status_code == 200, second.text
    params = ac_source.queries[-1][1]
    assert params["anchor"] == source_time("2026-08-12T08:01:00")
    assert params["row_limit"] == 4


async def test_raw_samples_reject_a_window_longer_than_a_month(
    app_client: httpx.AsyncClient,
) -> None:
    """验证原始采样拒绝超过一个月的时间窗。Args: app_client。"""
    unit = await bound_unit(app_client, "超月")
    response = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-samples"
        "?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z"
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41613


async def test_raw_samples_reject_an_unparsable_cursor(
    app_client: httpx.AsyncClient,
) -> None:
    """验证原始采样拒绝无法解析的游标。Args: app_client。"""
    unit = await bound_unit(app_client, "坏游标")
    response = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-samples?{WINDOW}&after=!!!"
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41615


async def test_raw_samples_need_a_binding_first(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询原始采样前必须完成数据源绑定。Args: app_client。"""
    unit = await bound_unit(app_client, "未绑定")
    await app_client.delete(f"{PREFIX}/ac-units/{unit}/data-bindings/{DATASET}")
    response = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-samples?{WINDOW}"
    )
    assert response.status_code == 404
    assert response.json()["code"] == 41610


async def test_an_unknown_ac_unit_is_reported_as_such(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的空调机组返回 404。Args: app_client。"""
    response = await app_client.get(
        f"{PREFIX}/ac-units/{MISSING_ID}/raw-samples?{WINDOW}"
    )
    assert response.status_code == 404
    assert response.json()["code"] == 41603


async def test_raw_series_echo_the_bucket_width_they_chose(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证聚合序列回显所选分桶宽度并返回 UTC 数据点。

    Args: app_client, ac_source。
    """
    ac_source.buckets.append(
        {
            "bucket_ts": source_time("2026-08-12T08:00:00"),
            "workshop_temp_avg": 22.25,
        }
    )
    unit = await bound_unit(app_client, "序列")
    response = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-series?{WINDOW}"
        "&metrics=workshop_temp_avg&max_points=100"
    )
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["interval_minutes"] == 5
    assert data["metrics"] == ["workshop_temp_avg"]
    assert data["points"] == [
        {
            "ts": "2026-08-12T00:00:00.000Z",
            "values": {"workshop_temp_avg": 22.25},
        }
    ]


async def test_raw_series_reject_a_metric_outside_the_catalog(
    app_client: httpx.AsyncClient,
) -> None:
    """验证聚合序列拒绝目录之外的指标。Args: app_client。"""
    unit = await bound_unit(app_client, "未知指标")
    response = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-series?{WINDOW}&metrics=room_pressure"
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41614


async def test_raw_series_reject_a_point_budget_over_the_cap(
    app_client: httpx.AsyncClient,
) -> None:
    """验证聚合序列拒绝超出上限的点数预算。Args: app_client。"""
    unit = await bound_unit(app_client, "点数超限")
    response = await app_client.get(
        f"{PREFIX}/ac-units/{unit}/raw-series?{WINDOW}"
        "&metrics=workshop_temp_avg&max_points=5000"
    )
    assert response.status_code == 400
    assert response.json()["code"] == 40001


@pytest.mark.parametrize(
    ("label", "query"),
    [
        ("表格", f"raw-samples?{WINDOW}"),
        ("序列", f"raw-series?{WINDOW}&metrics=workshop_temp_avg"),
    ],
    ids=["samples", "series"],
)
async def test_an_unreachable_source_is_a_retryable_503(
    app_client: httpx.AsyncClient,
    ac_source: FakeSource,
    label: str,
    query: str,
) -> None:
    """验证外部数据源不可达时返回可重试的 503。

    Args: app_client, ac_source, label, query。
    """
    unit = await bound_unit(app_client, f"不可用{label}")
    ac_source.failure = DependencyUnavailable("外库挂了")
    response = await app_client.get(f"{PREFIX}/ac-units/{unit}/{query}")
    assert response.status_code == 503
    assert response.json()["code"] == 51601

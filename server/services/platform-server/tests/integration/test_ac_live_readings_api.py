"""验证房间实时读数接口的窗口、时区、运行态与缺测口径契约。"""

import uuid
from collections.abc import Callable
from datetime import datetime
from typing import Any, Protocol

import httpx
import pytest

from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.datasets import (
    OUTDOOR_METRICS,
    RAW_MINUTE_METRICS,
)

PREFIX = "/api/v1/platform"  # 平台接口路径前缀
DATASET = "raw_minute"  # 默认测试数据集标识
OBJECT = "KTStartData_K01"  # 首台机组默认数据源对象名
SECOND_OBJECT = "KTStartData_K02"  # 次台机组默认数据源对象名
MISSING_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 不存在的房间标识
WINDOW_MINUTES = 15  # 实时回看窗口分钟数

SignHeaders = Callable[..., dict[str, str]]

pytestmark = pytest.mark.requires_postgres


class FakeSource(Protocol):
    """描述实时读数测试数据源替身的属性协议。"""

    samples: list[dict[str, object]]
    queries: list[tuple[str, dict[str, object]]]
    failure: Exception | None


def source_time(text: str) -> datetime:
    """将无时区文本解析为源端本地时刻。

    Args: text。
    """
    return datetime.fromisoformat(text)


def sample_row(**over: Any) -> dict[str, object]:
    """构造包含完整测点字段的源端样本行。

    Args: over。
    """
    row: dict[str, object] = {
        "CT": source_time("2026-08-12T08:05:00"),
        "workshop_temp_avg": 24.5,
        "workshop_humidity_avg": 55.0,
        "fresh_air_temp": 30.0,
        "fresh_air_humidity": 70.0,
        "chilled_water_supply_temp": 7.5,
        "fan_frequency": 42.0,
    }
    row.update(over)
    return row


def zeroed_row(at: str) -> dict[str, object]:
    """构造除时间戳外全部读数为零的异常样本行。

    Args: at。
    """
    row = sample_row(CT=source_time(at))
    return {key: (value if key == "CT" else 0.0) for key, value in row.items()}


async def seed_room(client: httpx.AsyncClient, label: str) -> str:
    """建一个空房间并返回它的 id。

    Args: client, label。
    """
    workshop = await client.post(
        f"{PREFIX}/workshops",
        json={"name": f"{label}车间{uuid.uuid4().hex[:6]}"},
    )
    assert workshop.status_code == 201, workshop.text
    room = await client.post(
        f"{PREFIX}/rooms",
        json={
            "workshop_id": workshop.json()["data"]["id"],
            "name": f"{label}房",
        },
    )
    assert room.status_code == 201, room.text
    return str(room.json()["data"]["id"])


async def add_unit(
    client: httpx.AsyncClient,
    room_id: str,
    *,
    serial: str,
    source_object: str | None = OBJECT,
) -> str:
    """向指定房间新增机组并按需绑定数据源对象。

    Args: client, room_id, serial, source_object。
    """
    unit = await client.post(
        f"{PREFIX}/ac-units",
        json={"serial": serial, "name": serial, "room_id": room_id},
    )
    assert unit.status_code == 201, unit.text
    ac_unit_id = str(unit.json()["data"]["id"])
    if source_object is not None:
        bound = await client.put(
            f"{PREFIX}/ac-units/{ac_unit_id}/data-bindings/{DATASET}",
            json={"source_object": source_object},
        )
        assert bound.status_code == 200, bound.text
    return ac_unit_id


async def one_unit_room(
    client: httpx.AsyncClient, label: str
) -> tuple[str, str]:
    """一个房间加一台绑好的空调，返回 (房间 id, serial)。

    Args: client, label。
    """
    room = await seed_room(client, label)
    serial = f"AC-{uuid.uuid4().hex[:8]}"
    await add_unit(client, room, serial=serial)
    return room, serial


async def read_units(
    client: httpx.AsyncClient, room_id: str
) -> list[dict[str, Any]]:
    """取一个房间的当下读数并返回机组数组。

    Args: client, room_id。
    """
    response = await client.get(f"{PREFIX}/rooms/{room_id}/live-readings")
    assert response.status_code == 200, response.text
    units: list[dict[str, Any]] = response.json()["data"]["units"]
    return units


async def test_the_last_row_in_the_window_is_reported_in_utc(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证返回窗口内最新一条读数并换算为 UTC 时间。

    Args: app_client, ac_source。
    """
    ac_source.samples.extend(
        [
            sample_row(
                CT=source_time("2026-08-12T08:04:00"), workshop_temp_avg=20.0
            ),
            sample_row(CT=source_time("2026-08-12T08:05:00")),
        ]
    )
    room, serial = await one_unit_room(app_client, "读数")
    response = await app_client.get(f"{PREFIX}/rooms/{room}/live-readings")
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["lookback_minutes"] == 15
    assert data["as_of"].endswith("Z")
    unit = data["units"][0]
    assert unit["serial"] == serial
    assert unit["sampled_at"] == "2026-08-12T00:05:00.000Z"
    assert unit["readings"] == {
        metric.key: sample_row().get(metric.key)
        for metric in (*RAW_MINUTE_METRICS, *OUTDOOR_METRICS)
    }


async def test_the_window_asked_of_the_source_is_local_and_fifteen_minutes(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证请求源端数据时使用无时区本地时间且窗口跨度为十五分钟。

    Args: app_client, ac_source。
    """
    ac_source.samples.append(sample_row())
    room, _ = await one_unit_room(app_client, "窗口")
    await read_units(app_client, room)
    params = ac_source.queries[-1][1]
    anchor, range_end = params["anchor"], params["range_end"]
    assert isinstance(anchor, datetime)
    assert isinstance(range_end, datetime)
    assert anchor.tzinfo is None
    assert (range_end - anchor).total_seconds() == WINDOW_MINUTES * 60


@pytest.mark.parametrize(
    ("frequency", "expected"),
    [(None, None), (-2.0, None), (0.0, False), (42.0, True)],
    ids=["null", "invalid", "stopped", "running"],
)
async def test_a_null_frequency_is_unknown_not_stopped(
    app_client: httpx.AsyncClient,
    ac_source: FakeSource,
    frequency: float | None,
    expected: bool | None,
) -> None:
    """验证风机频率缺失或非法时运行状态上报为未知。

    Args: app_client, ac_source, frequency, expected。
    """
    ac_source.samples.append(sample_row(fan_frequency=frequency))
    room, _ = await one_unit_room(app_client, f"频率{frequency}")
    units = await read_units(app_client, room)
    assert units[0]["is_running"] is expected


async def test_a_temperature_spike_is_reported_as_missing(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证超出可信范围的温度值按缺测上报且不影响同组其他指标。

    Args: app_client, ac_source。
    """
    ac_source.samples.append(
        sample_row(workshop_temp_avg=273305.0, fresh_air_temp=-99.0)
    )
    room, _ = await one_unit_room(app_client, "尖峰")
    readings = (await read_units(app_client, room))[0]["readings"]
    assert readings["workshop_temp_avg"] is None
    assert readings["fresh_air_temp"] is None
    assert readings["workshop_humidity_avg"] == 55.0


async def test_a_unit_with_no_row_in_the_window_is_all_unknown(
    app_client: httpx.AsyncClient,
) -> None:
    """验证窗口内无样本时时刻、运行态与全部读数均上报为空。

    Args: app_client。
    """
    room, serial = await one_unit_room(app_client, "无行")
    units = await read_units(app_client, room)
    assert units == [
        {
            "serial": serial,
            "sampled_at": None,
            "raw_sampled_at": None,
            "raw_values": None,
            "is_running": None,
            "readings": dict.fromkeys(
                metric.key for metric in (*RAW_MINUTE_METRICS, *OUTDOOR_METRICS)
            ),
        }
    ]


async def test_a_zeroed_last_row_falls_back_to_the_previous_usable_one(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证最新样本全零时回退采用窗内更早的可用样本。

    Args: app_client, ac_source。
    """
    ac_source.samples.extend(
        [
            sample_row(
                CT=source_time("2026-08-12T08:03:00"), workshop_temp_avg=24.5
            ),
            zeroed_row("2026-08-12T08:04:00"),
            zeroed_row("2026-08-12T08:05:00"),
        ]
    )
    room, _ = await one_unit_room(app_client, "清零回退")
    unit = (await read_units(app_client, room))[0]
    assert unit["sampled_at"] == "2026-08-12T00:03:00.000Z"
    assert unit["readings"]["workshop_temp_avg"] == 24.5
    assert unit["is_running"] is True


async def test_a_window_of_nothing_but_zeroed_rows_reads_as_no_data(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证窗口内全部为全零行时按无数据上报。

    Args: app_client, ac_source。
    """
    ac_source.samples.extend(
        [zeroed_row("2026-08-12T08:04:00"), zeroed_row("2026-08-12T08:05:00")]
    )
    room, _ = await one_unit_room(app_client, "全清零")
    unit = (await read_units(app_client, room))[0]
    assert unit["sampled_at"] is None
    assert unit["is_running"] is None
    assert unit["readings"]["workshop_temp_avg"] is None
    assert unit["readings"]["workshop_humidity_avg"] is None


async def test_only_bound_units_show_up_and_they_are_sorted_by_serial(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证仅返回已绑定数据源的机组并按编号升序排列。

    Args: app_client, ac_source。
    """
    ac_source.samples.append(sample_row())
    room = await seed_room(app_client, "排序")
    suffix = uuid.uuid4().hex[:8]
    await add_unit(
        app_client, room, serial=f"B2-{suffix}", source_object=SECOND_OBJECT
    )
    await add_unit(app_client, room, serial=f"A1-{suffix}")
    await add_unit(app_client, room, serial=f"C3-{suffix}", source_object=None)
    units = await read_units(app_client, room)
    assert [item["serial"] for item in units] == [
        f"A1-{suffix}",
        f"B2-{suffix}",
    ]


async def test_a_room_without_any_bound_unit_reports_an_empty_list(
    app_client: httpx.AsyncClient,
) -> None:
    """验证房间无已绑定机组时返回空列表。

    Args: app_client。
    """
    room = await seed_room(app_client, "未绑")
    await add_unit(
        app_client,
        room,
        serial=f"AC-{uuid.uuid4().hex[:8]}",
        source_object=None,
    )
    assert await read_units(app_client, room) == []


async def test_an_unreachable_source_is_a_retryable_503(
    app_client: httpx.AsyncClient, ac_source: FakeSource
) -> None:
    """验证外部数据源不可达时返回 503 服务不可用。

    Args: app_client, ac_source。
    """
    room, _ = await one_unit_room(app_client, "不可用")
    ac_source.failure = DependencyUnavailable("外库挂了")
    response = await app_client.get(f"{PREFIX}/rooms/{room}/live-readings")
    assert response.status_code == 503
    assert response.json()["code"] == 51601


async def test_an_unknown_room_is_reported_as_such(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的房间实时读数返回 404。

    Args: app_client。
    """
    response = await app_client.get(
        f"{PREFIX}/rooms/{MISSING_ID}/live-readings"
    )
    assert response.status_code == 404
    assert response.json()["code"] == 41602

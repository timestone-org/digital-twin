"""校验空调开机重算区间的解析、裁剪、降级与时刻校验契约。"""

import asyncio
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Protocol

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcStartupBatch,
    AcStartupEpisode,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.services import ac_startup_query
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    ExtractionRules,
)
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_SET_CHANGED,
    OUTCOME_USABLE,
)


class FakeAcSource(Protocol):
    """定义测试用外部空调数据源桩对象的接口协议。"""

    failure: Exception | None
    extent: list[dict[str, object]]
    delay_s: float


PREFIX = "/api/v1/platform"  # 平台接口前缀
BASE = datetime(2026, 3, 1, tzinfo=UTC)  # 测试基准时刻
MISSING_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 不存在的资源标识
READINGS = {"K11": {"workshop_temp_avg": 26.5}}  # 默认测试读数

SignHeaders = Callable[..., dict[str, str]]


def at(minute: int) -> datetime:
    """基准时刻起的第 n 分钟。

    Args: minute。
    """
    return BASE + timedelta(minutes=minute)


async def make_room(session: AsyncSession, label: str) -> uuid.UUID:
    """建一个车间与一个房间，返回房间 id。

    Args: session, label。
    """
    workshop = Workshop(name=f"{label}车间{uuid.uuid4().hex[:8]}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name=f"{label}房")
    session.add(room)
    await session.flush()
    return room.id


async def make_batch(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    is_current: bool = True,
    fingerprint: str | None = None,
) -> AcStartupBatch:
    """落一个已就绪的批次。

    Args: session, room_id, is_current, fingerprint。
    """
    configuration = await load_configuration(
        session, room_id, timezone="Asia/Shanghai", rules=ExtractionRules()
    )
    batch = AcStartupBatch(
        room_id=room_id,
        params_fingerprint=fingerprint or configuration.fingerprint(),
        configuration_snapshot=configuration.snapshot(),
        logic_version=LOGIC_VERSION,
        window_start=at(0),
        window_end=at(1440),
        status=BATCH_STATUS_READY,
        is_current=is_current,
        shard_total=1,
        shard_done=1,
        episode_count=0,
        unmatched_exclusion_count=2,
    )
    session.add(batch)
    await session.flush()
    return batch


async def make_episode(
    session: AsyncSession,
    batch: AcStartupBatch,
    *,
    minute: int,
    running_set: list[str],
    outcome: str = OUTCOME_USABLE,
) -> None:
    """落一条事件。

    Args: session, batch, minute, running_set, outcome。
    """
    complied = at(minute + 20) if outcome == OUTCOME_USABLE else None
    session.add(
        AcStartupEpisode(
            batch_id=batch.id,
            room_id=batch.room_id,
            started_at=at(minute),
            running_set=running_set,
            complied_at=complied,
            duration_minutes=20 if complied else None,
            outcome=outcome,
            readings=READINGS,
        )
    )
    await session.flush()


async def bound_room(session: AsyncSession, label: str) -> uuid.UUID:
    """一个房间，里面有一台绑好了原始数据的空调。

    Args: session, label。
    """
    room_id = await make_room(session, label)
    unit = AcUnit(room_id=room_id, serial=f"K11-{label}", name=f"{label}机")
    session.add(unit)
    await session.flush()
    session.add(
        AcDataBinding(
            ac_unit_id=unit.id,
            dataset="raw_minute",
            source_object="KTStartData_K01",
        )
    )
    await session.flush()
    return room_id


async def seeded_room(session: AsyncSession, label: str) -> uuid.UUID:
    """一个房间加一个当前批次与三条事件。

    Args: session, label。
    """
    room_id = await make_room(session, label)
    batch = await make_batch(session, room_id)
    await make_episode(session, batch, minute=10, running_set=["K11"])
    await make_episode(session, batch, minute=200, running_set=["K11", "K12"])
    await make_episode(
        session,
        batch,
        minute=400,
        running_set=["K11"],
        outcome=OUTCOME_SET_CHANGED,
    )
    return room_id


SOURCE_START = "2023-01-01T00:00:00.000Z"  # 数据源可用起始时刻
SOURCE_END = "2026-08-12T00:00:00.000Z"  # 数据源可用结束时刻


async def test_an_empty_body_rebuilds_the_whole_available_history(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证空请求体按数据源实际可用范围重算全量历史。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "全史")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild", json={}
    )
    assert response.status_code == 202
    data = response.json()["data"]
    assert data["window_start"] == SOURCE_START
    assert data["window_end"] == SOURCE_END
    assert data["is_clamped"] is False
    assert data["shard_total"] == 44


async def test_omitting_one_bound_fills_it_from_the_source(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证仅指定一端边界时另一端按数据源范围补齐。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "补一端")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild",
        json={"window_start": "2026-06-01T00:00:00Z"},
    )
    assert response.status_code == 202
    data = response.json()["data"]
    assert data["window_start"] == "2026-06-01T00:00:00.000Z"
    assert data["window_end"] == SOURCE_END
    assert data["is_clamped"] is False


async def test_a_window_wider_than_the_source_is_clamped(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证请求区间超出数据源范围时被裁剪并标记。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "裁剪")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild",
        json={
            "window_start": "2015-01-01T00:00:00Z",
            "window_end": "2030-01-01T00:00:00Z",
        },
    )
    assert response.status_code == 202
    data = response.json()["data"]
    assert data["window_start"] == SOURCE_START
    assert data["window_end"] == SOURCE_END
    assert data["is_clamped"] is True


async def test_a_window_with_no_overlap_is_rejected(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证请求区间与数据源范围无交集时被拒绝。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "无交集")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild",
        json={
            "window_start": "2015-01-01T00:00:00Z",
            "window_end": "2016-01-01T00:00:00Z",
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41613
    assert "2023-01-01" in response.json()["message"]


async def test_an_unbound_room_cannot_resolve_a_window(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证未绑定数据源的房间发起重算时返回冲突错误。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "没绑定")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild", json={}
    )
    assert response.status_code == 409
    assert response.json()["code"] == 41617


async def test_the_batches_summary_exposes_the_source_range(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证批次汇总接口返回数据源可用范围及检查结果。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "数据范围")
    response = await app_client.get(f"{PREFIX}/rooms/{room_id}/startup-batches")
    assert response.status_code == 200
    assert response.json()["data"]["source_range"] == {
        "start": SOURCE_START,
        "end": SOURCE_END,
    }
    (check,) = response.json()["data"]["source_checks"]
    assert check["status"] == "available"
    assert check["serial"] == "K11-数据范围"
    assert check["available_range"] == response.json()["data"]["source_range"]


async def test_an_unbound_room_reports_no_source_range(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证未绑定数据源的房间在汇总中上报缺失绑定状态。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "无范围")
    unit = AcUnit(room_id=room_id, serial="K11-尚未绑定", name="未绑定机组")
    db_session.add(unit)
    await db_session.flush()
    response = await app_client.get(f"{PREFIX}/rooms/{room_id}/startup-batches")
    assert response.status_code == 200
    assert response.json()["data"]["source_range"] is None
    assert response.json()["data"]["source_checks"] == [
        {
            "ac_unit_id": str(unit.id),
            "serial": unit.serial,
            "status": "missing_binding",
            "available_range": None,
        }
    ]


async def test_an_unreachable_source_does_not_break_the_batches_page(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    ac_source: FakeAcSource,
) -> None:
    """验证数据源不可达时批次汇总仍正常返回并标注不可用。

    Args: app_client, db_session, ac_source。
    """
    room_id = await bound_room(db_session, "外库不可用")
    await make_batch(db_session, room_id)
    ac_source.failure = DependencyUnavailable("外部数据源暂时不可用")
    response = await app_client.get(f"{PREFIX}/rooms/{room_id}/startup-batches")
    assert response.status_code == 200
    assert response.json()["data"]["source_range"] is None
    assert (
        response.json()["data"]["source_checks"][0]["status"] == "unavailable"
    )
    assert response.json()["data"]["current"]["status"] == "ready"


async def test_a_slow_source_does_not_hold_the_batches_page(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    ac_source: FakeAcSource,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据源响应过慢时批次汇总及时返回并标注不可用。

    Args: app_client, db_session, ac_source, monkeypatch。
    """
    room_id = await bound_room(db_session, "外库很慢")
    ac_source.delay_s = 30.0
    monkeypatch.setattr(ac_startup_query, "SOURCE_RANGE_BUDGET_S", 0.05)
    async with asyncio.timeout(5):
        response = await app_client.get(
            f"{PREFIX}/rooms/{room_id}/startup-batches"
        )
    assert response.status_code == 200
    assert response.json()["data"]["source_range"] is None
    assert (
        response.json()["data"]["source_checks"][0]["status"] == "unavailable"
    )


async def test_an_unreachable_source_fails_a_rebuild(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    ac_source: FakeAcSource,
) -> None:
    """验证数据源不可达时重算请求返回服务不可用错误。

    Args: app_client, db_session, ac_source。
    """
    room_id = await bound_room(db_session, "写面不可用")
    ac_source.failure = DependencyUnavailable("外部数据源暂时不可用")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild", json={}
    )
    assert response.status_code == 503
    assert response.json()["code"] == 51601


async def test_a_bound_room_whose_source_is_empty_has_no_range(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    ac_source: FakeAcSource,
) -> None:
    """验证已绑定但无历史数据的数据源返回无历史状态并拒绝重算。

    Args: app_client, db_session, ac_source。
    """
    room_id = await bound_room(db_session, "空数据源")
    ac_source.extent = []
    listed = await app_client.get(f"{PREFIX}/rooms/{room_id}/startup-batches")
    assert listed.json()["data"]["source_range"] is None
    assert listed.json()["data"]["source_checks"][0]["status"] == "no_history"
    rebuilt = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild", json={}
    )
    assert rebuilt.status_code == 409
    assert rebuilt.json()["code"] == 41617


async def test_a_rebuild_window_without_a_timezone_is_400(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证重算请求中的无时区时间戳返回校验错误。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "无时区")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild",
        json={"window_start": "2025-01-01T00:00:00"},
    )
    assert response.status_code == 400, response.text
    assert response.json()["details"][0]["code"] == "timezone_aware"


async def test_an_exclusion_moment_without_a_timezone_is_400(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证排除接口路径中的无时区时间戳返回校验错误。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "路径无时区")
    response = await app_client.put(
        f"{PREFIX}/rooms/{room_id}/startup-exclusions/2026-03-01T00:10:00",
        json={"reason": "现场在调试"},
    )
    assert response.status_code == 400, response.text
    assert response.json()["details"][0]["code"] == "timezone_aware"


async def test_the_episode_duration_is_the_stored_one(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证事件列表接口直接返回已存储的持续时长。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "存的时长")
    batch = await make_batch(db_session, room_id)
    db_session.add(
        AcStartupEpisode(
            batch_id=batch.id,
            room_id=room_id,
            started_at=at(10),
            running_set=["K11"],
            complied_at=at(30),
            duration_minutes=19,
            outcome=OUTCOME_USABLE,
            readings=READINGS,
        )
    )
    await db_session.flush()
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes"
    )
    assert response.status_code == 200, response.text
    items = response.json()["data"]["items"]
    assert [item["duration_minutes"] for item in items] == [19]

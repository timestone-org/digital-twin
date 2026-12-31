"""验证开机批次摘要、重建入队、人工排除与鉴权接口契约。"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Protocol

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import encode_cursor
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcStartupBatch,
    AcStartupEpisode,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    ExtractionRules,
)
from platform_server.apps.hvac.services.ac_startup_service import (
    fail_batch,
    request_rebuild,
)
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_FAILED,
    BATCH_STATUS_READY,
    BATCH_STATUS_RUNNING,
    OUTCOME_SET_CHANGED,
    OUTCOME_USABLE,
)


class FakeAcSource(Protocol):
    """描述外部数据源测试替身的协议接口。"""

    failure: Exception | None
    extent: list[dict[str, object]]


PREFIX = "/api/v1/platform"  # 平台接口前缀
BASE = datetime(2026, 3, 1, tzinfo=UTC)  # 测试基准时刻
MISSING_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 不存在的资源标识
READINGS = {"K11": {"workshop_temp_avg": 26.5}}  # 默认起始帧读数

SignHeaders = Callable[..., dict[str, str]]  # 测试鉴权头构造签名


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


async def test_the_batches_summary_carries_progress_and_coverage(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证批次摘要返回当前批次、进度、覆盖度与未匹配排除数。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "摘要")
    response = await app_client.get(f"{PREFIX}/rooms/{room_id}/startup-batches")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["current"] is not None
    assert data["current"]["is_current"] is True
    assert data["current"]["shard_total"] == 1
    assert data["current"]["unmatched_exclusion_count"] == 2
    assert data["coverage"] == [
        {"running_set": ["K11"], "usable_count": 1},
        {"running_set": ["K11", "K12"], "usable_count": 1},
    ]
    assert data["is_stale"] is False
    assert data["expected_fingerprint"] == data["current"]["params_fingerprint"]


async def test_a_fingerprint_from_another_ruleset_is_reported_stale(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证参数指纹不一致时批次摘要标记为过期。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "过期")
    await make_batch(db_session, room_id, fingerprint="b" * 64)
    response = await app_client.get(f"{PREFIX}/rooms/{room_id}/startup-batches")
    assert response.status_code == 200
    assert response.json()["data"]["is_stale"] is True


async def test_a_room_without_a_current_batch_is_not_stale(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证无当前批次的房间不标记为过期且覆盖度为空。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "没算过")
    response = await app_client.get(f"{PREFIX}/rooms/{room_id}/startup-batches")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["current"] is None
    assert data["is_stale"] is False
    assert data["coverage"] == []


async def test_rebuilding_only_enqueues(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证发起重建仅返回运行中批次且不会同步产生事件。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "入队")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild",
        json={
            "window_start": "2026-01-01T00:00:00Z",
            "window_end": "2026-03-01T00:00:00Z",
        },
    )
    assert response.status_code == 202
    data = response.json()["data"]
    assert data["status"] == BATCH_STATUS_RUNNING
    assert data["shard_total"] == 2
    episodes = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes"
    )
    assert episodes.json()["data"]["items"] == []


async def test_a_second_rebuild_while_one_runs_is_rejected(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证已有重建任务运行时重复发起重建返回冲突错误。

    Args: app_client, db_session。
    """
    room_id = await bound_room(db_session, "重复入队")
    body = {
        "window_start": "2026-01-01T00:00:00Z",
        "window_end": "2026-02-01T00:00:00Z",
    }
    first = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild", json=body
    )
    assert first.status_code == 202
    second = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild", json=body
    )
    assert second.status_code == 409
    assert second.json()["code"] == 41616


async def test_an_inverted_rebuild_window_is_rejected(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证时间窗倒置的重建请求被拒绝。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "倒置区间")
    response = await app_client.post(
        f"{PREFIX}/rooms/{room_id}/startup-batches:rebuild",
        json={
            "window_start": "2026-03-01T00:00:00Z",
            "window_end": "2026-01-01T00:00:00Z",
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41613


async def test_an_exclusion_is_idempotent_and_shows_on_the_episode(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证人工排除可幂等覆盖并在事件列表中展示排除原因。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "排除")
    moment = "2026-03-01T00:10:00Z"
    path = f"{PREFIX}/rooms/{room_id}/startup-exclusions/{moment}"
    first = await app_client.put(path, json={"reason": "现场在调试"})
    assert first.status_code == 200
    assert first.json()["data"]["excluded_by"] == "测试员"
    second = await app_client.put(path, json={"reason": "门开着"})
    assert second.status_code == 200
    assert second.json()["data"]["reason"] == "门开着"

    episodes = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes"
    )
    marked = [
        item for item in episodes.json()["data"]["items"] if item["is_excluded"]
    ]
    assert len(marked) == 1
    assert marked[0]["exclusion_reason"] == "门开着"


async def test_an_exclusion_may_point_at_a_moment_with_no_episode(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证人工排除允许指向当前无对应事件的时间点。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "落空")
    response = await app_client.put(
        f"{PREFIX}/rooms/{room_id}/startup-exclusions/2026-03-09T09:09:00Z",
        json={"reason": "参数变过之后落空的那条"},
    )
    assert response.status_code == 200


async def test_deleting_an_exclusion_is_idempotent(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证重复取消人工排除保持幂等并清除事件排除标记。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "取消排除")
    moment = "2026-03-01T00:10:00Z"
    path = f"{PREFIX}/rooms/{room_id}/startup-exclusions/{moment}"
    await app_client.put(path, json={"reason": "现场在调试"})
    assert (await app_client.delete(path)).status_code == 204
    assert (await app_client.delete(path)).status_code == 204
    episodes = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes"
    )
    assert all(
        item["is_excluded"] is False
        for item in episodes.json()["data"]["items"]
    )


async def test_an_empty_exclusion_reason_is_rejected(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证空原因的人工排除请求返回 400。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "空原因")
    response = await app_client.put(
        f"{PREFIX}/rooms/{room_id}/startup-exclusions/2026-03-01T00:10:00Z",
        json={"reason": ""},
    )
    assert response.status_code == 400


@pytest.mark.parametrize(
    "path",
    ["startup-episodes", "startup-batches"],
    ids=["episodes", "batches"],
)
async def test_reads_need_the_view_code(
    app_client: httpx.AsyncClient,
    sign: SignHeaders,
    db_session: AsyncSession,
    path: str,
) -> None:
    """验证查询事件与批次接口需要查看权限。

    Args: app_client, sign, db_session, path。
    """
    room_id = await make_room(db_session, f"读权限{path}")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/{path}", headers=sign((AC_MANAGE,))
    )
    assert response.status_code == 403


async def test_writes_need_the_manage_code(
    app_client: httpx.AsyncClient,
    sign: SignHeaders,
    db_session: AsyncSession,
) -> None:
    """验证写入人工排除接口需要管理权限。

    Args: app_client, sign, db_session。
    """
    room_id = await make_room(db_session, "写权限")
    response = await app_client.put(
        f"{PREFIX}/rooms/{room_id}/startup-exclusions/2026-03-01T00:10:00Z",
        json={"reason": "现场在调试"},
        headers=sign((AC_VIEW,)),
    )
    assert response.status_code == 403


@pytest.mark.parametrize(
    "action",
    ["rebuild", "exclude", "unexclude"],
    ids=["rebuild", "put-exclusion", "delete-exclusion"],
)
async def test_writes_against_a_missing_room_are_not_found(
    app_client: httpx.AsyncClient, action: str
) -> None:
    """验证对不存在房间发起重建或排除变更返回 404。

    Args: app_client, action。
    """
    moment = "2026-03-01T00:10:00Z"
    if action == "rebuild":
        response = await app_client.post(
            f"{PREFIX}/rooms/{MISSING_ID}/startup-batches:rebuild",
            json={
                "window_start": "2026-01-01T00:00:00Z",
                "window_end": "2026-02-01T00:00:00Z",
            },
        )
    elif action == "exclude":
        response = await app_client.put(
            f"{PREFIX}/rooms/{MISSING_ID}/startup-exclusions/{moment}",
            json={"reason": "现场在调试"},
        )
    else:
        response = await app_client.delete(
            f"{PREFIX}/rooms/{MISSING_ID}/startup-exclusions/{moment}"
        )
    assert response.status_code == 404
    assert response.json()["code"] == 41602


@pytest.mark.parametrize(
    "payload",
    [{"nothing": "here"}, {"before": "not-a-timestamp"}],
    ids=["missing-anchor", "unparseable-anchor"],
)
async def test_a_well_formed_cursor_with_junk_inside_is_rejected(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    payload: dict[str, str],
) -> None:
    """验证内容无效的游标会被拒绝并返回 400。

    Args: app_client, db_session, payload。
    """
    room_id = await seeded_room(db_session, "坏锚点")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes",
        params={"after": encode_cursor(payload)},
    )
    assert response.status_code == 400


async def test_a_batch_that_could_not_be_enqueued_is_marked_failed(
    db_session: AsyncSession,
) -> None:
    """验证标记入队失败后批次状态更新为失败。

    Args: db_session。
    """
    room_id = await make_room(db_session, "入队失败")
    plan = await request_rebuild(
        db_session,
        room_id=room_id,
        window=TimeWindow(start=at(0), end=at(1440)),
        rules=ExtractionRules(),
        timezone="Asia/Shanghai",
    )
    failed = await fail_batch(db_session, plan.batch.id)
    assert failed is not None
    assert failed.status == BATCH_STATUS_FAILED


async def test_failing_a_batch_that_already_finished_does_nothing(
    db_session: AsyncSession,
) -> None:
    """验证已完成的批次不会被改写为失败状态。

    Args: db_session。
    """
    room_id = await make_room(db_session, "已收尾")
    batch = await make_batch(db_session, room_id)
    assert await fail_batch(db_session, batch.id) is None

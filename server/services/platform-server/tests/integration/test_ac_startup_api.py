"""验证开机事件查询接口的空状态、分页、排序与过滤契约。"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.models import (
    AcStartupBatch,
    AcStartupEpisode,
    Room,
    Workshop,
)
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
    OUTCOME_UNASSESSED,
    OUTCOME_USABLE,
)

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


async def test_a_room_that_was_never_extracted_returns_an_empty_page(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证从未抽取过的房间返回合法空分页。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "空房")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes"
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["items"] == []
    assert data["has_more"] is False
    assert data["next"] is None


async def test_a_missing_room_is_a_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在房间时返回 404 与对应错误码。

    Args: app_client。
    """
    response = await app_client.get(
        f"{PREFIX}/rooms/{MISSING_ID}/startup-episodes"
    )
    assert response.status_code == 404
    assert response.json()["code"] == 41602


async def test_episodes_come_back_newest_first(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证事件列表按起始时刻倒序返回并携带关键字段。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "列表")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes"
    )
    assert response.status_code == 200
    items = response.json()["data"]["items"]
    assert [item["duration_minutes"] for item in items] == [None, 20, 20]
    assert items[0]["outcome"] == OUTCOME_SET_CHANGED
    assert items[-1]["running_set"] == ["K11"]
    assert items[-1]["readings"] == READINGS
    assert items[-1]["is_excluded"] is False
    assert items[-1]["exclusion_reason"] is None


async def test_episodes_page_through_a_cursor(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证事件列表支持基于游标的连续翻页。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "翻页")
    first = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes", params={"limit": 2}
    )
    assert first.status_code == 200
    page = first.json()["data"]
    assert len(page["items"]) == 2
    assert page["has_more"] is True
    second = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes",
        params={"limit": 2, "after": page["next"]},
    )
    assert second.status_code == 200
    rest = second.json()["data"]
    assert len(rest["items"]) == 1
    assert rest["has_more"] is False
    assert rest["items"][0]["started_at"] < page["items"][-1]["started_at"]


async def test_a_broken_cursor_is_rejected_not_a_crash(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证非法游标参数返回 400。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "坏游标")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes",
        params={"after": "not-a-cursor"},
    )
    assert response.status_code == 400


async def test_episodes_filter_by_outcome(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证事件列表支持按结果类型过滤。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "结果过滤")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes",
        params={"outcome": OUTCOME_USABLE},
    )
    assert response.status_code == 200
    items = response.json()["data"]["items"]
    assert {item["outcome"] for item in items} == {OUTCOME_USABLE}
    assert len(items) == 2


async def test_an_unassessed_filter_is_accepted_before_extraction_writes_it(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证无未评估事件时按未评估过滤返回空列表。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "未评估读取")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes",
        params={"outcome": "unassessed"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["items"] == []


async def test_reader_returns_a_stored_unassessed_episode(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证列表与过滤接口均正确返回已存储的未评估事件。

    Args: app_client, db_session。
    """
    room_id = await make_room(db_session, "未评估兼容")
    batch = await make_batch(db_session, room_id)
    await make_episode(
        db_session,
        batch,
        minute=10,
        running_set=["K11"],
        outcome=OUTCOME_USABLE,
    )
    await make_episode(
        db_session,
        batch,
        minute=20,
        running_set=["K11"],
        outcome=OUTCOME_UNASSESSED,
    )
    path = f"{PREFIX}/rooms/{room_id}/startup-episodes"
    listing = await app_client.get(path)
    assert listing.status_code == 200, listing.text
    assert [item["outcome"] for item in listing.json()["data"]["items"]] == [
        OUTCOME_UNASSESSED,
        OUTCOME_USABLE,
    ]
    filtered = await app_client.get(
        path, params={"outcome": OUTCOME_UNASSESSED}
    )
    assert filtered.status_code == 200, filtered.text
    [found] = filtered.json()["data"]["items"]
    assert found["outcome"] == OUTCOME_UNASSESSED
    assert found["complied_at"] is None
    assert found["duration_minutes"] is None


async def test_episodes_filter_by_running_set_ignoring_order(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证按运行组合过滤时忽略输入顺序。

    Args: app_client, db_session。
    """
    room_id = await seeded_room(db_session, "组合过滤")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes",
        params={"running_set": "K12,K11"},
    )
    assert response.status_code == 200
    items = response.json()["data"]["items"]
    assert [item["running_set"] for item in items] == [["K11", "K12"]]


@pytest.mark.parametrize(
    ("params", "reason"),
    [
        ({"outcome": "maybe"}, "结果不在目录内"),
        ({"running_set": " , "}, "组合为空"),
    ],
    ids=["unknown-outcome", "empty-running-set"],
)
async def test_a_bad_filter_is_rejected(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    params: dict[str, str],
    reason: str,
) -> None:
    """验证非法过滤参数返回 400。

    Args: app_client, db_session, params, reason。
    """
    room_id = await seeded_room(db_session, f"坏过滤{reason}")
    response = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/startup-episodes", params=params
    )
    assert response.status_code == 400

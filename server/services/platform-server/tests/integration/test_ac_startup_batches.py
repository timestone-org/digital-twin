"""验证抽取批次持久层的当前批次唯一性、切换、清理与约束契约。"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from integration.legacy_hvac.shards import list_startup_shards_by_batch
from platform_server.apps.hvac.crud import (
    ac_startup_batch_crud,
    ac_startup_shard_crud,
)
from platform_server.apps.hvac.models import AcStartupBatch, Room, Workshop
from platform_server.apps.hvac.startups import (
    BATCH_RETENTION,
    BATCH_STATUS_READY,
)

BASE = datetime(2026, 3, 1, 0, 0, tzinfo=UTC)  # 测试基准时刻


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


def make_batch(
    room_id: uuid.UUID,
    *,
    status: str = BATCH_STATUS_READY,
    is_current: bool = False,
    created: int = 0,
) -> AcStartupBatch:
    """构造指定状态与创建偏移的批次实体。

    Args: room_id, status, is_current, created（相对基准时刻的分钟偏移）。
    """
    return AcStartupBatch(
        room_id=room_id,
        params_fingerprint="a" * 64,
        logic_version=1,
        window_start=at(0),
        window_end=at(1440),
        status=status,
        is_current=is_current,
        created_at=at(created),
    )


async def seeded_batches(
    session: AsyncSession, room_id: uuid.UUID, count: int
) -> list[AcStartupBatch]:
    """按建立时刻先后落几个批次，最老的在前。

    Args: session, room_id, count。
    """
    batches = [
        make_batch(room_id, created=offset) for offset in range(1, count + 1)
    ]
    for batch in batches:
        session.add(batch)
        await session.flush()
    return batches


async def test_a_room_can_only_have_one_current_batch(
    db_session: AsyncSession,
) -> None:
    """验证同一房间不允许同时存在两个当前批次。

    Args: db_session。
    """
    room_id = await make_room(db_session, "唯一")
    db_session.add(make_batch(room_id, is_current=True))
    await db_session.flush()
    db_session.add(make_batch(room_id, is_current=True))
    with pytest.raises(IntegrityError):
        await db_session.flush()
    await db_session.rollback()


async def test_two_rooms_may_each_have_a_current_batch(
    db_session: AsyncSession,
) -> None:
    """验证不同房间可以各自拥有一个当前批次。

    Args: db_session。
    """
    first = await make_room(db_session, "甲")
    second = await make_room(db_session, "乙")
    db_session.add(make_batch(first, is_current=True))
    db_session.add(make_batch(second, is_current=True))
    await db_session.flush()
    assert await ac_startup_batch_crud.find_current(db_session, first)
    assert await ac_startup_batch_crud.find_current(db_session, second)


async def test_promoting_a_batch_demotes_the_previous_current_one(
    db_session: AsyncSession,
) -> None:
    """验证晋升新批次会将原当前批次降级为非当前。

    Args: db_session。
    """
    room_id = await make_room(db_session, "切换")
    old = make_batch(room_id, is_current=True)
    db_session.add(old)
    await db_session.flush()
    fresh = make_batch(room_id)
    db_session.add(fresh)
    await ac_startup_batch_crud.promote_current(db_session, fresh)
    current = await ac_startup_batch_crud.find_current(db_session, room_id)
    assert current is not None
    assert current.id == fresh.id
    assert old.is_current is False


async def test_promoting_the_current_batch_again_keeps_it_current(
    db_session: AsyncSession,
) -> None:
    """验证重复晋升当前批次仍保持其当前状态。

    Args: db_session。
    """
    room_id = await make_room(db_session, "重复")
    batch = make_batch(room_id)
    db_session.add(batch)
    await ac_startup_batch_crud.promote_current(db_session, batch)
    await ac_startup_batch_crud.promote_current(db_session, batch)
    current = await ac_startup_batch_crud.find_current(db_session, room_id)
    assert current is not None
    assert current.id == batch.id


async def test_a_room_without_a_current_batch_reports_none(
    db_session: AsyncSession,
) -> None:
    """验证尚未存在当前批次的房间查询返回空值。

    Args: db_session。
    """
    room_id = await make_room(db_session, "空房")
    assert await ac_startup_batch_crud.find_current(db_session, room_id) is None


async def test_listing_batches_puts_the_newest_first(
    db_session: AsyncSession,
) -> None:
    """验证批次列表按创建时间倒序并遵守数量上限。

    Args: db_session。
    """
    room_id = await make_room(db_session, "列表")
    batches = await seeded_batches(db_session, room_id, 4)
    found = await ac_startup_batch_crud.list_by_room(
        db_session, room_id, limit=2
    )
    assert [item.id for item in found] == [batches[3].id, batches[2].id]


async def test_pruning_keeps_only_the_newest_batches(
    db_session: AsyncSession,
) -> None:
    """验证清理操作仅保留指定数量的最新批次。

    Args: db_session。
    """
    room_id = await make_room(db_session, "清理")
    batches = await seeded_batches(db_session, room_id, 5)
    removed = await ac_startup_batch_crud.prune(
        db_session, room_id, keep=BATCH_RETENTION
    )
    assert set(removed) == {batches[0].id, batches[1].id}
    kept = await ac_startup_batch_crud.list_by_room(
        db_session, room_id, limit=10
    )
    assert len(kept) == BATCH_RETENTION


async def test_pruning_never_removes_the_current_batch(
    db_session: AsyncSession,
) -> None:
    """验证清理操作不会删除当前正在使用的批次。

    Args: db_session。
    """
    room_id = await make_room(db_session, "护当前")
    batches = await seeded_batches(db_session, room_id, 5)
    await ac_startup_batch_crud.promote_current(db_session, batches[0])
    removed = await ac_startup_batch_crud.prune(db_session, room_id, keep=2)
    assert set(removed) == {batches[1].id, batches[2].id}


async def test_pruning_a_room_within_the_limit_removes_nothing(
    db_session: AsyncSession,
) -> None:
    """验证批次数未超过保留上限时不执行删除。

    Args: db_session。
    """
    room_id = await make_room(db_session, "未超")
    await seeded_batches(db_session, room_id, 1)
    assert (
        await ac_startup_batch_crud.prune(
            db_session, room_id, keep=BATCH_RETENTION
        )
        == []
    )


async def test_an_unknown_batch_status_is_rejected(
    db_session: AsyncSession,
) -> None:
    """验证非法批次状态会被数据约束拒绝。

    Args: db_session。
    """
    room_id = await make_room(db_session, "怪状态")
    db_session.add(make_batch(room_id, status="paused"))
    with pytest.raises(IntegrityError):
        await db_session.flush()
    await db_session.rollback()


async def test_a_batch_window_must_be_ordered(
    db_session: AsyncSession,
) -> None:
    """验证时间窗倒置的批次会被数据约束拒绝。

    Args: db_session。
    """
    room_id = await make_room(db_session, "倒置")
    batch = make_batch(room_id)
    batch.window_end = batch.window_start
    db_session.add(batch)
    with pytest.raises(IntegrityError):
        await db_session.flush()
    await db_session.rollback()


async def test_seeding_no_shards_writes_nothing(
    db_session: AsyncSession,
) -> None:
    """验证传入空分片列表时不会写入任何分片记录。

    Args: db_session。
    """
    room_id = await make_room(db_session, "无片")
    batch = make_batch(room_id)
    db_session.add(batch)
    await db_session.flush()
    await ac_startup_shard_crud.seed(db_session, batch.id, [])
    assert await list_startup_shards_by_batch(db_session, batch.id) == []

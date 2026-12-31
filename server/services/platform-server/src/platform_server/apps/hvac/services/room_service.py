"""房间台账管理服务，提供房间的查询、创建、更新与删除能力。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.hvac.crud import ac_unit_crud, room_crud
from platform_server.apps.hvac.crud.room import DEFAULT_ORDER, SORTABLE
from platform_server.apps.hvac.errors import (
    RoomNameTaken,
    RoomNotEmpty,
    RoomNotFound,
)
from platform_server.apps.hvac.models import Room, Workshop
from platform_server.apps.hvac.schemas import (
    RoomCreateIn,
    RoomOut,
    RoomUpdateIn,
)
from platform_server.apps.hvac.services.changes import given_changes
from platform_server.apps.hvac.services.presenters import (
    location_to_workshop_ref,
    to_room_out,
    to_workshop_ref,
)
from platform_server.apps.hvac.services.workshop_service import (
    require_workshop,
)

_logger = get_logger("platform.hvac.room")


async def list_rooms(
    session: AsyncSession,
    *,
    workshop_id: uuid.UUID | None,
    keyword: str | None,
    page: PageParams,
    sort: str | None,
) -> Page[RoomOut]:
    """分页查询房间列表及其所属车间与空调数量。

    Args: session, workshop_id, keyword, page, sort。
    """
    statement = room_crud.order_by_whitelist(
        room_crud.build_query(workshop_id=workshop_id, keyword=keyword),
        sort=sort,
        allowed=dict(SORTABLE),
        default=DEFAULT_ORDER,
    )
    rows, total = await room_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    ids = frozenset(row.id for row in rows)
    counts = await room_crud.ac_unit_counts(session, ids)
    locations = await room_crud.locations(session, ids)
    return Page[RoomOut](
        items=[
            to_room_out(
                row,
                workshop=location_to_workshop_ref(locations[row.id]),
                ac_unit_count=counts.get(row.id, 0),
            )
            for row in rows
        ],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_room(session: AsyncSession, room_id: uuid.UUID) -> RoomOut:
    """查询指定房间的详细信息。Args: session, room_id。"""
    return await _present(session, await require_room(session, room_id))


async def create_room(
    session: AsyncSession, *, payload: RoomCreateIn
) -> RoomOut:
    """创建房间台账记录。Args: session, payload。"""
    workshop = await require_workshop(session, payload.workshop_id)
    room = Room(workshop_id=workshop.id, name=payload.name)
    session.add(room)
    await _flush(session)
    _logger.info("room_created", "房间已创建", room_id=str(room.id))
    return to_room_out(
        room, workshop=to_workshop_ref(workshop), ac_unit_count=0
    )


async def update_room(
    session: AsyncSession, *, room_id: uuid.UUID, payload: RoomUpdateIn
) -> RoomOut:
    """更新房间信息，支持调整所属车间。Args: session, room_id, payload。"""
    room = await require_room(session, room_id)
    changes = given_changes(payload)
    target = changes.get("workshop_id")
    target_workshop = (
        await require_workshop(session, target)
        if isinstance(target, uuid.UUID)
        else None
    )
    room_crud.apply_changes(room, changes)
    await _flush(session)
    _logger.info("room_updated", "房间已更新", room_id=str(room.id))
    return await _present(session, room, workshop=target_workshop)


async def delete_room(session: AsyncSession, *, room_id: uuid.UUID) -> None:
    """删除没有空调及历史记录的空房间。Args: session, room_id。"""
    room = await require_room(session, room_id)
    if await ac_unit_crud.count_by_room(session, room.id) > 0:
        raise RoomNotEmpty("该房间里还有空调，请先把它们改派到别的房间")
    if await room_crud.has_history(session, room.id):
        raise RoomNotEmpty("该房间还有模型或开关机事件记录，不能删除")
    await room_crud.delete(session, room)
    try:
        await session.flush()
    except IntegrityError as error:
        raise RoomNotEmpty("该房间还有关联数据，不能删除") from error
    _logger.info("room_deleted", "房间已删除", room_id=str(room.id))


async def require_room(session: AsyncSession, room_id: uuid.UUID) -> Room:
    """查询并返回指定房间，不存在时抛出未找到错误。Args: session, room_id。"""
    room = await room_crud.get(session, room_id)
    if room is None:
        raise RoomNotFound("房间不存在")
    return room


async def _present(
    session: AsyncSession,
    room: Room,
    *,
    workshop: Workshop | None = None,
) -> RoomOut:
    """将房间实体转换为含车间与空调数的输出模型。

    Args: session, room, workshop。
    """
    owner = (
        workshop
        if workshop is not None
        else await require_workshop(session, room.workshop_id)
    )
    return to_room_out(
        room,
        workshop=to_workshop_ref(owner),
        ac_unit_count=await ac_unit_crud.count_by_room(session, room.id),
    )


async def _flush(session: AsyncSession) -> None:
    """提交当前变更并将重名冲突转换为业务错误。Args: session。"""
    try:
        await session.flush()
    except IntegrityError as error:
        raise RoomNameTaken("同一车间下已有同名房间") from error

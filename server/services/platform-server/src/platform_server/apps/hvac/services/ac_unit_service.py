"""空调台账管理服务，提供空调的查询、建档、更新、删除与改派能力。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.hvac.crud import (
    RoomLocation,
    ac_data_binding_crud,
    ac_metric_limit_crud,
    ac_unit_crud,
    room_crud,
)
from platform_server.apps.hvac.crud.ac_unit import DEFAULT_ORDER, SORTABLE
from platform_server.apps.hvac.errors import (
    AcUnitNotFound,
    AcUnitSerialTaken,
    RoomNotFound,
)
from platform_server.apps.hvac.models import AcUnit
from platform_server.apps.hvac.schemas import (
    AcUnitCreateIn,
    AcUnitFilters,
    AcUnitOut,
    AcUnitRelocateIn,
    AcUnitRelocateOut,
    AcUnitUpdateIn,
    RoomRef,
)
from platform_server.apps.hvac.services.ac_configuration_guard import (
    lock_unit,
    lock_units,
)
from platform_server.apps.hvac.services.changes import given_changes
from platform_server.apps.hvac.services.presenters import (
    location_to_workshop_ref,
    to_ac_unit_out,
)

_logger = get_logger("platform.hvac.ac_unit")


async def list_ac_units(
    session: AsyncSession,
    *,
    filters: AcUnitFilters,
    page: PageParams,
    sort: str | None,
) -> Page[AcUnitOut]:
    """分页查询空调列表及其所属房间与车间信息。

    Args: session, filters, page, sort。
    """
    statement = ac_unit_crud.order_by_whitelist(
        ac_unit_crud.build_query(filters),
        sort=sort,
        allowed=dict(SORTABLE),
        default=DEFAULT_ORDER,
    )
    rows, total = await ac_unit_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    locations = await room_crud.locations(
        session, frozenset(row.room_id for row in rows)
    )
    return Page[AcUnitOut](
        items=[
            to_ac_unit_out(row, location=locations[row.room_id]) for row in rows
        ],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_ac_unit(
    session: AsyncSession, ac_unit_id: uuid.UUID
) -> AcUnitOut:
    """查询指定空调的详细信息。Args: session, ac_unit_id。"""
    return await _present(session, await _require_ac_unit(session, ac_unit_id))


async def create_ac_unit(
    session: AsyncSession, *, payload: AcUnitCreateIn
) -> AcUnitOut:
    """新建空调台账记录。Args: session, payload。"""
    await room_crud.lock_configuration(session, frozenset({payload.room_id}))
    location = await _require_location(session, payload.room_id)
    ac_unit = AcUnit(
        room_id=location.room_id, serial=payload.serial, name=payload.name
    )
    session.add(ac_unit)
    await _flush(session)
    _logger.info("ac_unit_created", "空调已建档", ac_unit_id=str(ac_unit.id))
    return to_ac_unit_out(ac_unit, location=location)


async def update_ac_unit(
    session: AsyncSession, *, ac_unit_id: uuid.UUID, payload: AcUnitUpdateIn
) -> AcUnitOut:
    """更新空调信息，支持调整所属房间。Args: session, ac_unit_id, payload。"""
    changes = given_changes(payload)
    target = changes.get("room_id")
    ac_unit = (
        await lock_units(
            session,
            frozenset({ac_unit_id}),
            target_room_id=target if isinstance(target, uuid.UUID) else None,
        )
    )[0]
    target_location = (
        await _require_location(session, target)
        if isinstance(target, uuid.UUID)
        else None
    )
    ac_unit_crud.apply_changes(ac_unit, changes)
    await _flush(session)
    _logger.info("ac_unit_updated", "空调已更新", ac_unit_id=str(ac_unit.id))
    if target_location is not None:
        return to_ac_unit_out(ac_unit, location=target_location)
    return await _present(session, ac_unit)


async def delete_ac_unit(
    session: AsyncSession, *, ac_unit_id: uuid.UUID
) -> None:
    """删除空调及其关联的数据源绑定与达标范围。Args: session, ac_unit_id。"""
    ac_unit = await lock_unit(session, ac_unit_id)
    await ac_data_binding_crud.delete_by_ac_unit(session, ac_unit.id)
    await ac_metric_limit_crud.delete_by_ac_unit(session, ac_unit.id)
    await ac_unit_crud.delete(session, ac_unit)
    await session.flush()
    _logger.info("ac_unit_deleted", "空调已删除", ac_unit_id=str(ac_unit.id))


async def relocate_ac_units(
    session: AsyncSession, *, payload: AcUnitRelocateIn
) -> AcUnitRelocateOut:
    """将一批空调统一改派到指定房间，任一编号不存在时整批报错。

    Args: session, payload。
    """
    requested = frozenset(payload.ac_unit_ids)
    found = await lock_units(session, requested, target_room_id=payload.room_id)
    location = await _require_location(session, payload.room_id)
    moved = [item for item in found if item.room_id != location.room_id]
    for item in moved:
        item.room_id = location.room_id
    await session.flush()
    _logger.info(
        "ac_units_relocated",
        "空调已改派",
        room_id=str(location.room_id),
        moved_count=len(moved),
    )
    return AcUnitRelocateOut(
        moved_count=len(moved),
        room=RoomRef(id=location.room_id, name=location.room_name),
        workshop=location_to_workshop_ref(location),
    )


async def _require_ac_unit(
    session: AsyncSession, ac_unit_id: uuid.UUID
) -> AcUnit:
    """查询指定空调，不存在时抛出未找到错误。Args: session, ac_unit_id。"""
    ac_unit = await ac_unit_crud.get(session, ac_unit_id)
    if ac_unit is None:
        raise AcUnitNotFound("空调不存在")
    return ac_unit


async def _require_location(
    session: AsyncSession, room_id: uuid.UUID
) -> RoomLocation:
    """查询指定房间的位置信息，不存在时报错。Args: session, room_id。"""
    locations = await room_crud.locations(session, frozenset({room_id}))
    location = locations.get(room_id)
    if location is None:
        raise RoomNotFound("房间不存在")
    return location


async def _present(session: AsyncSession, ac_unit: AcUnit) -> AcUnitOut:
    """将空调实体转换为包含房间与车间信息的输出模型。Args: session, ac_unit。"""
    return to_ac_unit_out(
        ac_unit, location=await _require_location(session, ac_unit.room_id)
    )


async def _flush(session: AsyncSession) -> None:
    """提交当前变更并将序号冲突转换为业务错误。Args: session。"""
    try:
        await session.flush()
    except IntegrityError as error:
        raise AcUnitSerialTaken("空调序号已被占用") from error

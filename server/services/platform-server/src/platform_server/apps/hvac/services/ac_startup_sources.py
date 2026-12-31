"""核对房间各机组数据源绑定与可用分钟数据范围。"""

import asyncio
import uuid

from lib.logging import get_logger
from platform_server.apps.hvac.errors import SourceUnavailable
from platform_server.apps.hvac.schemas.ac_startup import (
    SourceRangeOut,
    StartupSourceCheckOut,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceExtent,
)

_logger = get_logger("platform.hvac.ac_startup_query")


async def check_source_ranges(
    reader: AcSourceReader,
    room_id: uuid.UUID,
    configuration: RoomConfiguration,
    budget_s: float,
) -> tuple[SourceRangeOut | None, list[StartupSourceCheckOut]]:
    """在预算内读取各绑定对象范围并生成机组核对结果。

    Args: reader, room_id, configuration, budget_s。
    """
    bindings = {b.unit.serial: b.source_object for b in configuration.units}
    extents: dict[str, SourceExtent | None] = {}
    pending: str | None = None
    try:
        async with asyncio.timeout(budget_s):
            for source in dict.fromkeys(bindings.values()):
                pending = source
                extents[source] = await reader.fetch_extent(source)
                pending = None
    except TimeoutError:
        _logger.warning(
            "ac_startup_source_range_timeout",
            "EMS 分钟范围读取超时",
            room_id=str(room_id),
        )
    except SourceUnavailable:
        _logger.warning(
            "ac_startup_source_range_unavailable",
            "EMS 分钟范围读取失败",
            room_id=str(room_id),
        )

    checks = [
        _unit_check(unit_id, serial, bindings.get(serial), extents, pending)
        for serial, unit_id in configuration.member_ids.items()
    ]
    available = [extent for extent in extents.values() if extent]
    if pending is not None or not available:
        return None, checks
    return (
        SourceRangeOut(
            start=min(extent.start for extent in available),
            end=max(extent.end for extent in available),
        ),
        checks,
    )


def _unit_check(
    unit_id: uuid.UUID,
    serial: str,
    source: str | None,
    extents: dict[str, SourceExtent | None],
    failed_source: str | None,
) -> StartupSourceCheckOut:
    """构造单台机组的数据源核对结果。

    Args: unit_id, serial, source, extents, failed_source。
    """
    if source is None:
        return StartupSourceCheckOut(
            ac_unit_id=unit_id,
            serial=serial,
            status="missing_binding",
            available_range=None,
        )
    if source not in extents:
        return StartupSourceCheckOut(
            ac_unit_id=unit_id,
            serial=serial,
            status="unavailable" if source == failed_source else "not_checked",
            available_range=None,
        )
    extent = extents[source]
    return StartupSourceCheckOut(
        ac_unit_id=unit_id,
        serial=serial,
        status="no_history" if extent is None else "available",
        available_range=(
            SourceRangeOut(start=extent.start, end=extent.end)
            if extent
            else None
        ),
    )

"""提供房间内机组最新实时读数及连续停机时长的读取能力。"""

import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.datasets import (
    GROUP_TEMPERATURE,
    OUTDOOR_METRICS,
    RAW_MINUTE_METRIC_KEYS,
    RAW_MINUTE_METRICS,
)
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
)
from platform_server.apps.hvac.schemas import (
    LiveReadingsOut,
    LiveReadingValuesOut,
    LiveUnitReadingOut,
    TimeWindow,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    load_bound_units,
)
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
    is_plausible_celsius,
    is_zeroed_row,
    numeric_values,
    running_state,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.room_service import require_room
from platform_server.apps.hvac.services.sessions import Sessions

LOOKBACK_MINUTES = 15  # 实时读数回看窗口（分钟）
_MAX_WINDOW_ROWS = 4000  # 单次回看查询最大行数

_OUTDOOR_KEYS = tuple(  # 室外气象测点列名
    metric.key for metric in OUTDOOR_METRICS
)
_ALL_COLUMNS = (*RAW_MINUTE_METRIC_KEYS, *_OUTDOOR_KEYS)  # 全部观测测点列名
_CELSIUS_METRICS = frozenset(  # 摄氏温度测点集合
    metric.key
    for metric in RAW_MINUTE_METRICS
    if metric.group == GROUP_TEMPERATURE and "steam" not in metric.key
)


async def read_live(
    sessions: Sessions, reader: AcSourceReader, *, room_id: uuid.UUID
) -> LiveReadingsOut:
    """读取指定房间内各绑定机组的实时读数。

    Args: sessions, reader, room_id。
    """
    async with sessions.session() as read:
        units = await load_live_units(read, room_id)
    return await fetch_live(reader, units)


async def load_live_units(
    session: AsyncSession, room_id: uuid.UUID
) -> list[BoundUnit]:
    """加载房间内需要读取实时读数的绑定机组。

    Args: session, room_id。
    """
    await require_room(session, room_id)
    return await load_bound_units(session, room_id)


async def fetch_live(
    reader: AcSourceReader,
    units: Sequence[BoundUnit],
    *,
    at: datetime | None = None,
) -> LiveReadingsOut:
    """读取各机组在回看窗口内的最新实时读数。

    Args: reader, units, at。
    """
    as_of = at or utcnow()
    lookback_minutes = reader.live_lookback_minutes
    window = TimeWindow(
        start=as_of - timedelta(minutes=lookback_minutes),
        end=as_of,
    )
    columns_by_object = await observation_columns_many(
        reader, [unit.source_object for unit in units]
    )
    readings = [
        await _unit_reading(
            reader,
            unit,
            window=window,
            columns=columns_by_object.get(
                unit.source_object.lower(), RAW_MINUTE_METRIC_KEYS
            ),
        )
        for unit in units
    ]
    stamps = [
        unit.sampled_at for unit in readings if unit.sampled_at is not None
    ]
    latest = max(stamps, default=as_of)
    prediction_at = (
        min(as_of, latest + timedelta(minutes=1)) if stamps else as_of
    )
    idle = (
        await _observed_idle(reader, units, readings, latest)
        if at is None
        else None
    )
    return LiveReadingsOut(
        as_of=as_of,
        prediction_at=prediction_at,
        idle_minutes=idle,
        lookback_minutes=lookback_minutes,
        units=readings,
    )


async def _observed_idle(
    reader: AcSourceReader,
    units: Sequence[BoundUnit],
    readings: Sequence[LiveUnitReadingOut],
    latest: datetime,
) -> int | None:
    """统计机组连续全停分钟数。Args: reader, units, readings, latest。"""
    if not readings or any(
        r.sampled_at != latest or r.is_running is None for r in readings
    ):
        return None
    if any(r.is_running for r in readings):
        return 0
    count = ExtractionRules().idle_lookback_minutes
    minute = timedelta(minutes=1)
    for unit in units:
        window = TimeWindow(
            start=latest - count * minute,
            end=latest,
        )
        rows = await reader.fetch_samples_through(
            source_object=unit.source_object,
            columns=DECISION_METRICS,
            window=window,
            row_limit=count + 1,
        )
        count = _off_minutes(rows, latest, count)
        if not count:
            return None
    return count


def _off_minutes(
    rows: Sequence[SourceRow], latest: datetime, limit: int
) -> int:
    """计算单台机组截至最新时刻的连续有效全停分钟数。

    Args: rows, latest, limit。
    """
    count = 0
    for row in reversed(rows):
        values = numeric_values(row)
        temperature = values.get("workshop_temp_avg")
        if (
            row.ts != latest - timedelta(minutes=count)
            or running_state(values) is not False
            or temperature is None
            or not is_plausible_celsius(temperature)
            or is_zeroed_row(values)
            or values.get("workshop_humidity_avg") is None
        ):
            break
        count += 1
        if count == limit:
            break
    return count


async def _unit_reading(
    reader: AcSourceReader,
    bound: BoundUnit,
    *,
    window: TimeWindow,
    columns: Sequence[str],
) -> LiveUnitReadingOut:
    """读取单台机组在窗口内的最新有效读数。

    Args: reader, bound, window, columns。
    """
    rows = await reader.fetch_samples(
        source_object=bound.source_object,
        columns=columns,
        window=window,
        row_limit=_MAX_WINDOW_ROWS,
    )
    latest = rows[-1] if rows else None
    latest_values = numeric_values(latest) if latest else None
    raw = (
        LiveReadingValuesOut.model_validate(_original_from(latest_values))
        if latest_values is not None
        else None
    )
    found = _last_usable(rows, latest_values=latest_values)
    if found is None:
        return _unknown(bound.unit.serial).model_copy(
            update={
                "raw_values": raw,
                "raw_sampled_at": latest.ts if latest else None,
            }
        )
    row, values = found
    frequency = values.get(METRIC_FAN_FREQUENCY)
    return LiveUnitReadingOut(
        serial=bound.unit.serial,
        sampled_at=row.ts,
        raw_sampled_at=latest.ts if latest else None,
        raw_values=raw,
        is_running=(
            running_state(values)
            if frequency is not None and frequency >= 0
            else None
        ),
        readings=_values_out(values),
    )


def _last_usable(
    rows: Sequence[SourceRow],
    *,
    latest_values: dict[str, float | None] | None = None,
) -> tuple[SourceRow, dict[str, float | None]] | None:
    """返回窗口内最后一条有效观测行及其数值读数。

    Args: rows, latest_values。
    """
    if not rows:
        return None
    if latest_values is not None:
        if not is_zeroed_row(latest_values):
            return rows[-1], latest_values
        candidates = rows[:-1]
    else:
        candidates = rows
    for row in reversed(candidates):
        values = numeric_values(row)
        if not is_zeroed_row(values):
            return row, values
    return None


def _unknown(serial: str) -> LiveUnitReadingOut:
    """构造各读数均未知的机组实时读数对象。

    Args: serial。
    """
    return LiveUnitReadingOut(
        serial=serial,
        sampled_at=None,
        is_running=None,
        readings=_values_out({}),
    )


def _observation_columns(described: Mapping[str, str]) -> tuple[str, ...]:
    """根据已探测的列结构组装观测列名列表。Args: described。"""
    present = {key.lower() for key in described}
    return (
        *RAW_MINUTE_METRIC_KEYS,
        *(key for key in _OUTDOOR_KEYS if key in present),
    )


async def observation_columns(
    reader: AcSourceReader, source_object: str
) -> tuple[str, ...]:
    """获取目标数据源对象实际支持的观测列名列表。

    Args: reader, source_object。
    """
    return _observation_columns(await reader.describe(source_object))


async def observation_columns_many(
    reader: AcSourceReader, source_objects: Sequence[str]
) -> dict[str, tuple[str, ...]]:
    """批量获取多个数据源对象实际支持的观测列名映射。

    Args: reader, source_objects。
    """
    described = await reader.describe_many(source_objects)
    return {
        key: _observation_columns(columns) for key, columns in described.items()
    }


def _original_from(
    values: Mapping[str, float | None],
) -> dict[str, float | None]:
    """从已收敛数值映射中提取原始观测读数。Args: values。"""
    return {key: values.get(key) for key in _ALL_COLUMNS}


def original_values(row: SourceRow) -> dict[str, float | None]:
    """提取单行原始观测数据中的有限数值读数。Args: row。"""
    return _original_from(numeric_values(row))


def raw_readings(row: SourceRow) -> dict[str, float | None]:
    """规范化单行原始测点观测数据。Args: row。"""
    values = numeric_values(row)
    if is_zeroed_row(values):
        return {}
    return {key: _reading(values, key) for key in _ALL_COLUMNS}


def _values_out(values: Mapping[str, float | None]) -> LiveReadingValuesOut:
    """将测点数值映射转换为对外读数模型。

    Args: values。
    """
    return LiveReadingValuesOut.model_validate(
        {key: _reading(values, key) for key in _ALL_COLUMNS}
    )


def _reading(values: Mapping[str, float | None], metric: str) -> float | None:
    """获取单个测点的有效读数。

    Args: values, metric。
    """
    value = values.get(metric)
    if value is None:
        return None
    if metric in _CELSIUS_METRICS and not is_plausible_celsius(value):
        return None
    return value

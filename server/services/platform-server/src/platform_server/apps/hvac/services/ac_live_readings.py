"""房间机组的当下读数：每台在回看窗内的最后一行。

判定口径（运行位、整行清零、温度可信区间、非数按缺测）全部复用抽取层的那份，见
`ac_startup_frames`。外库不可达时让 `SourceUnavailable` 冒出去，不返回陈旧
数据兜底（docs/adr/0006）。
"""

import math
import uuid
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.datasets import (
    GROUP_TEMPERATURE,
    OUTDOOR_METRICS,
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

# 回看窗（分钟）：外库逐分钟写入，再早的行回答不了「现在是什么状况」
LOOKBACK_MINUTES = 15
# ⚠ 取数 SQL 是升序 TOP：行数超过它就会截在窗口前段，「最后一行」于是变旧。
# 十几分钟的窗即使按秒写也只有千行量级
_MAX_WINDOW_ROWS = 4000

_COLUMNS = tuple(metric.key for metric in RAW_MINUTE_METRICS)
_OUTDOOR_KEYS = tuple(metric.key for metric in OUTDOOR_METRICS)
_CELSIUS_METRICS = frozenset(
    metric.key
    for metric in RAW_MINUTE_METRICS
    if metric.group == GROUP_TEMPERATURE and "steam" not in metric.key
)


async def read_live(
    sessions: Sessions, reader: AcSourceReader, *, room_id: uuid.UUID
) -> LiveReadingsOut:
    """房间里每台绑定了原始数据的机组的当下读数，serial 升序。

    Args: sessions, reader, room_id。
    """
    async with sessions.session() as read:
        units = await load_live_units(read, room_id)
    return await fetch_live(reader, units)


async def load_live_units(
    session: AsyncSession, room_id: uuid.UUID
) -> list[BoundUnit]:
    """要读实时读数的机组：房间不存在即 404。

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
    """逐台向外库取回看窗内的最后一行。⚠ 打的是外库，调用方不要开着事务。

    Args: reader, units。
    """
    as_of = at or utcnow()
    window = TimeWindow(
        start=as_of - timedelta(minutes=LOOKBACK_MINUTES),
        # 历史关机的第一帧已全停，试算用转变之前的工况。
        end=as_of,
    )
    readings = [
        await _unit_reading(reader, unit, window=window) for unit in units
    ]
    stamps = [
        unit.sampled_at for unit in readings if unit.sampled_at is not None
    ]
    # 预测下一采样分钟，查询时刻和实测时刻均保留；超过五分钟不前移。
    latest = max(stamps, default=as_of)
    prediction_at = (
        min(as_of, latest + timedelta(minutes=1))
        if as_of - latest <= timedelta(minutes=5)
        else as_of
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
        lookback_minutes=LOOKBACK_MINUTES,
        units=readings,
    )


async def _observed_idle(
    reader: AcSourceReader,
    units: Sequence[BoundUnit],
    readings: Sequence[LiveUnitReadingOut],
    latest: datetime,
) -> int | None:
    """统计连续全停分钟。Args: reader, units, readings, latest。"""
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
    reader: AcSourceReader, bound: BoundUnit, *, window: TimeWindow
) -> LiveUnitReadingOut:
    """一台机组在窗内的最后一条可用读数；一条都没有则全是未知。

    Args: reader, bound, window。
    """
    rows = await reader.fetch_samples(
        source_object=bound.source_object,
        columns=await observation_columns(reader, bound.source_object),
        window=window,
        row_limit=_MAX_WINDOW_ROWS,
    )
    latest = rows[-1] if rows else None
    raw = (
        LiveReadingValuesOut.model_validate(original_values(latest))
        if latest
        else None
    )
    found = _last_usable(rows)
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
            if frequency is not None
            and math.isfinite(frequency)
            and frequency >= 0
            else None
        ),
        readings=_values_out(values),
    )


def _last_usable(
    rows: Sequence[SourceRow],
) -> tuple[SourceRow, dict[str, float | None]] | None:
    """窗内最后一条非清零行连同它的数值读数；一条都没有给 None。

    ⚠ 往回退而不是照原样报出末行：整行清零是采集缺陷，0.0℃ 会被当成一个真实
    的冷读数喂进开机决策。
    Args: rows（按时刻升序）。
    """
    for row in reversed(rows):
        values = numeric_values(row)
        if not is_zeroed_row(values):
            return row, values
    return None


def _unknown(serial: str) -> LiveUnitReadingOut:
    """窗内没有可用行的那一台：时刻、运行位与所有读数全是未知。

    Args: serial。
    """
    return LiveUnitReadingOut(
        serial=serial,
        sampled_at=None,
        is_running=None,
        readings=_values_out({}),
    )


async def observation_columns(
    reader: AcSourceReader, source_object: str
) -> tuple[str, ...]:
    """老视图可缺少气象列。Args: reader, source_object。"""
    present = {key.lower() for key in await reader.describe(source_object)}
    return (*_COLUMNS, *(key for key in _OUTDOOR_KEYS if key in present))


def original_values(row: SourceRow) -> dict[str, float | None]:
    """保留有限原值，逐机派生特征独立执行质量检查。Args: row。"""
    values = numeric_values(row)
    return {
        key: value if value is not None and math.isfinite(value) else None
        for key in (*_COLUMNS, *_OUTDOOR_KEYS)
        for value in (values.get(key),)
    }


def raw_readings(row: SourceRow) -> dict[str, float | None]:
    """规范化一行 EMS 原始测点。Args: row。"""
    values = numeric_values(row)
    if is_zeroed_row(values):
        return {}
    return {key: _reading(values, key) for key in (*_COLUMNS, *_OUTDOOR_KEYS)}


def _values_out(values: Mapping[str, float | None]) -> LiveReadingValuesOut:
    """原始测点的对外形态。

    Args: values。
    """
    return LiveReadingValuesOut.model_validate(
        {key: _reading(values, key) for key in (*_COLUMNS, *_OUTDOOR_KEYS)}
    )


def _reading(values: Mapping[str, float | None], metric: str) -> float | None:
    """一个读数：缺测、或温度超出可信区间，都给 None。

    Args: values, metric。
    """
    value = values.get(metric)
    if value is None or not math.isfinite(value):
        return None
    if metric in _CELSIUS_METRICS and not is_plausible_celsius(value):
        return None
    return value

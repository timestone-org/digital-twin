"""从 EMS 全停观测计算保守的提前关机建议。"""

import asyncio
import math
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from itertools import pairwise
from typing import Literal

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.errors import ModelNotFound, SourceUnavailable
from platform_server.apps.hvac.rooms import (
    METRIC_FAN_FREQUENCY,
    METRIC_WORKSHOP_HUMIDITY,
    RoomUnit,
)
from platform_server.apps.hvac.schemas.ac_data import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_frames import (
    DECISION_METRICS,
    build_frames,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    Frame,
)
from platform_server.apps.hvac.services.sessions import Sessions

_MINUTE = timedelta(minutes=1)
_MIN_SAMPLES = 3
_SOURCE_BUDGET_S = 10
_MAX_ADVANCE_MINUTES = 180

ShutdownStatus = Literal[
    "recommended",
    "insufficient_samples",
    "no_compliance",
    "no_advance",
    "incomplete_sources",
]


@dataclass(frozen=True)
class ShutdownAnalysis:
    """结论、样本数及最后确认达标的保守分钟数。"""

    status: ShutdownStatus
    sample_count: int = 0
    observed_minutes: int | None = None
    advance_minutes: int | None = None
    recommended_shutdown_at: datetime | None = None


@dataclass(frozen=True)
class ShutdownQuery:
    """目标达标时刻和历史分析窗口。"""

    target_at: datetime
    lookback_days: int
    margin_minutes: int


def _durations(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    expected: Sequence[RoomUnit],
    timezone: str,
) -> list[int]:
    """统计全停后连续可证明达标的分钟，缺帧、复开与越界截断。"""
    durations: list[int] = []
    start: datetime | None = None
    for previous, frame in pairwise(frames):
        is_off = (
            _has_observations(frame)
            and not frame.running
            and frame.ts - previous.ts == _MINUTE
        )
        if not is_off or not _is_comparable(
            units, expected, frame.ts, timezone
        ):
            start = None
        elif previous.running and _has_observations(previous):
            start = frame.ts
            durations.append(0)
        if start is not None:
            if all(
                unit.is_in_band(frame.readings.get(unit.serial, {}))
                for unit in expected
            ):
                durations[-1] = (frame.ts - start) // _MINUTE
            else:
                start = None
    return durations


def _has_observations(frame: Frame) -> bool:
    return frame.is_valid and all(
        _in_observed_range(values.get(METRIC_FAN_FREQUENCY))
        and _in_observed_range(
            values.get(METRIC_WORKSHOP_HUMIDITY), maximum=100
        )
        for values in frame.readings.values()
    )


def _in_observed_range(
    value: float | None, *, maximum: int | None = None
) -> bool:
    return (
        value is not None
        and math.isfinite(value)
        and value >= 0
        and (maximum is None or value <= maximum)
    )


def _is_comparable(
    units: Sequence[RoomUnit],
    expected: Sequence[RoomUnit],
    at: datetime,
    timezone: str,
) -> bool:
    return all(
        unit.at(at, timezone) == fixed
        for unit, fixed in zip(units, expected, strict=True)
    )


def analyze(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    target_at: datetime,
    *,
    timezone: str,
    margin_minutes: int,
) -> ShutdownAnalysis:
    """以同一达标范围下停机样本的经验低分位给出建议。"""
    expected = [unit.at(target_at, timezone) for unit in units]
    if not any(unit.bands for unit in expected):
        return ShutdownAnalysis("no_compliance")
    durations = sorted(_durations(frames, units, expected, timezone))
    count = len(durations)
    if count < _MIN_SAMPLES:
        return ShutdownAnalysis("insufficient_samples", sample_count=count)
    observed = durations[(count - 1) // 10]
    advance = min(_MAX_ADVANCE_MINUTES, max(0, observed - margin_minutes))
    for minute in range(1, advance + 1):
        if not _is_comparable(
            units, expected, target_at - minute * _MINUTE, timezone
        ):
            advance = minute - 1
            break
    return ShutdownAnalysis(
        "recommended" if advance else "no_advance",
        count,
        observed,
        advance,
        target_at - advance * _MINUTE if advance else None,
    )


async def for_model(
    sessions: Sessions,
    reader: AcSourceReader,
    model_id: uuid.UUID,
    query: ShutdownQuery,
) -> ShutdownAnalysis:
    """读取房间配置后在事务外读取有界 EMS 历史。"""
    async with sessions.session() as session:
        model = await ac_model_crud.get(session, model_id)
        if model is None:
            raise ModelNotFound("模型不存在")
        configuration = await load_configuration(
            session,
            model.room_id,
            timezone=reader.timezone,
            rules=ExtractionRules(),
        )
    units = configuration.units
    if not units or len(units) != len(configuration.members):
        return ShutdownAnalysis("incomplete_sources")
    end = min(query.target_at, utcnow())
    window = TimeWindow(
        start=end - timedelta(days=query.lookback_days), end=end
    )
    frames = await _read_frames(reader, configuration, window)
    return analyze(
        frames,
        [bound.unit for bound in units],
        query.target_at,
        timezone=reader.timezone,
        margin_minutes=query.margin_minutes,
    )


async def _read_frames(
    reader: AcSourceReader, configuration: RoomConfiguration, window: TimeWindow
) -> list[Frame]:
    cap = (window.end - window.start) // _MINUTE + 2
    try:
        async with asyncio.timeout(_SOURCE_BUDGET_S):
            rows = {
                bound.unit.serial: await reader.fetch_samples(
                    source_object=bound.source_object,
                    columns=DECISION_METRICS,
                    window=window,
                    row_limit=cap,
                )
                for bound in configuration.units
            }
    except TimeoutError as error:
        raise SourceUnavailable("停机分析读取历史数据超时") from error
    if any(
        len(found) >= cap or len({row.ts for row in found}) != len(found)
        for found in rows.values()
    ):
        raise SourceUnavailable("停机分析读取到重复或截断的历史数据")
    return build_frames(
        [bound.unit for bound in configuration.units],
        rows,
        timezone=reader.timezone,
    )

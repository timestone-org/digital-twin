"""提供基于历史全停观测的提前关机建议计算能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.errors import ModelNotFound
from platform_server.apps.hvac.prediction_modes import require_shutdown
from platform_server.apps.hvac.rooms import (
    RoomUnit,
)
from platform_server.apps.hvac.schemas.ac_data import TimeWindow
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_analysis import (
    _is_comparable,
    observe_shutdowns,
    read_shutdown_frames,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import (
    ExtractionRules,
    Frame,
)
from platform_server.apps.hvac.services.sessions import Sessions

_MINUTE = timedelta(minutes=1)  # 一分钟时间跨度
_MIN_SAMPLES = 3  # 建议所需最小样本数
_SOURCE_BUDGET_S = 10  # 外部读取时间预算（秒）
_MAX_ADVANCE_MINUTES = 180  # 最大提前关机分钟数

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
    workflow_model_version_id: uuid.UUID | None = None


@dataclass(frozen=True)
class ShutdownQuery:
    """目标达标时刻和历史分析窗口。"""

    target_at: datetime
    lookback_days: int
    margin_minutes: int
    serial: str | None = None


@dataclass(frozen=True)
class _Target:
    """描述单次提前关机估计的目标时刻与约束参数。"""

    at: datetime
    timezone: str
    margin_minutes: int
    serial: str | None = None


def analyze(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    target_at: datetime,
    *,
    timezone: str,
    margin_minutes: int,
) -> ShutdownAnalysis:
    """根据同一达标范围内的停机历史样本计算提前关机建议。

    Args: frames, units, target_at, timezone, margin_minutes。
    """
    return _estimate(
        frames, units, _Target(target_at, timezone, margin_minutes)
    )


def _estimate(
    frames: Sequence[Frame],
    units: Sequence[RoomUnit],
    target: _Target,
) -> ShutdownAnalysis:
    """按可比工况估计保守下界。Args: frames, units, target。"""
    expected = [unit.at(target.at, target.timezone) for unit in units]
    if not any(unit.bands for unit in expected):
        return ShutdownAnalysis("no_compliance")
    durations = sorted(
        row.hold_minutes
        for row in observe_shutdowns(
            frames, units, timezone=target.timezone, expected=expected
        )
        if target.serial is None
        or row.preceding.running == frozenset((target.serial,))
    )
    count = len(durations)
    if count < _MIN_SAMPLES:
        return ShutdownAnalysis("insufficient_samples", sample_count=count)
    observed = durations[(count - 1) // 10]
    advance = min(
        _MAX_ADVANCE_MINUTES, max(0, observed - target.margin_minutes)
    )
    for minute in range(1, advance + 1):
        if not _is_comparable(
            units, expected, target.at - minute * _MINUTE, target.timezone
        ):
            advance = minute - 1
            break
    return ShutdownAnalysis(
        "recommended" if advance else "no_advance",
        count,
        observed,
        advance,
        target.at - advance * _MINUTE if advance else None,
    )


async def for_model(
    sessions: Sessions,
    reader: AcSourceReader,
    model_id: uuid.UUID,
    query: ShutdownQuery,
) -> ShutdownAnalysis:
    """读取房间配置与历史观测并返回提前关机建议。

    Args: sessions, reader, model_id, query。
    """
    async with sessions.session() as session:
        model = await ac_model_crud.get(session, model_id)
        if model is None:
            raise ModelNotFound("模型不存在")
        require_shutdown(model.prediction_mode)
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
    frames = await read_shutdown_frames(reader, configuration, window)
    return _estimate(
        frames,
        [bound.unit for bound in units],
        _Target(
            query.target_at, reader.timezone, query.margin_minutes, query.serial
        ),
    )

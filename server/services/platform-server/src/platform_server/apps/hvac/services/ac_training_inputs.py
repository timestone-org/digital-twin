"""提供内置训练与开机工作流共用的房间事件与训练输入读取能力。"""

import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    ac_startup_batch_crud,
    ac_startup_episode_crud,
    ac_startup_exclusion_crud,
)
from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
    instant_compliance,
)
from platform_server.apps.hvac.models import (
    AcStartupBatch,
    AcStartupEpisode,
)
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    legacy_startup_assessment,
    load_configuration,
    read_batch_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.startup_assessment import cold_start_assessment
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
)


class TrainingRejected(Exception):
    """训练前置数据不足时抛出的异常。"""


@dataclass(frozen=True)
class TrainingInputs:
    """单次训练所需的全部输入数据集合。"""

    samples: list[EpisodeSample]
    units: list[RoomUnit]
    batch: AcStartupBatch
    configuration: RoomConfiguration
    precomputed_batch_id: uuid.UUID | None = None


async def load_training_inputs(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    timezone: str,
    precomputed_batch_id: uuid.UUID | None = None,
) -> TrainingInputs:
    """读取房间训练所需的可用事件与机组配置。

    Args: session, room_id, timezone, precomputed_batch_id。
    """
    batch = await resolve_training_batch(session, room_id, precomputed_batch_id)
    configuration = await load_configuration(
        session, room_id, timezone=timezone, rules=ExtractionRules()
    )
    bound = configuration.units
    if not bound:
        raise TrainingRejected("这个房间没有一台空调绑定了数据源")
    if precomputed_batch_id is None and (
        batch.configuration_snapshot is None
        or batch.params_fingerprint != configuration.fingerprint()
    ):
        raise TrainingRejected(
            "达标范围、季节或数据配置已变更，请先全量重算开机事件"
        )
    units = sorted((item.unit for item in bound), key=lambda unit: unit.serial)
    excluded = await ac_startup_exclusion_crud.map_by_room(session, room_id)
    episodes = await ac_startup_episode_crud.list_by_batch(session, batch.id)
    assessment = legacy_startup_assessment(
        batch, read_batch_configuration(batch)
    )
    samples = [
        _to_sample(row)
        for row in episodes
        if row.outcome == OUTCOME_USABLE
        and row.started_at not in excluded
        and (assessment is None or assessment.allows(row.started_at))
    ]
    if precomputed_batch_id is not None:
        samples = _screen_precomputed(samples, units, timezone)
    return TrainingInputs(
        samples=samples,
        units=units,
        batch=batch,
        configuration=configuration,
        precomputed_batch_id=precomputed_batch_id,
    )


async def resolve_training_batch(
    session: AsyncSession, room_id: uuid.UUID, batch_id: uuid.UUID | None
) -> AcStartupBatch:
    """解析训练使用的当前批次或指定批次。Args: session, room_id, batch_id。"""
    if batch_id is not None:
        return await require_precomputed_batch(session, room_id, batch_id)
    batch = await ac_startup_batch_crud.find_current(session, room_id)
    if batch is None:
        raise TrainingRejected("这个房间还没有抽取出来的当前批次，先去重算")
    return batch


async def require_precomputed_batch(
    session: AsyncSession, room_id: uuid.UUID, batch_id: uuid.UUID
) -> AcStartupBatch:
    """校验所选已完成批次存在且归属指定房间。

    Args: session, room_id, batch_id。
    """
    batch = await ac_startup_batch_crud.get(session, batch_id)
    if (
        batch is None
        or batch.room_id != room_id
        or batch.status != BATCH_STATUS_READY
    ):
        raise TrainingRejected("选中的开机事件批次不属于此房间或尚未计算完成")
    return batch


def _screen_precomputed(
    samples: list[EpisodeSample], units: list[RoomUnit], timezone: str
) -> list[EpisodeSample]:
    """筛选预计算批次中符合房间机组与工况规则的样本。

    Args: samples, units, timezone。
    """
    serials = frozenset(unit.serial for unit in units)
    assessment = cold_start_assessment(units, timezone)
    kept: list[EpisodeSample] = []
    for sample in samples:
        conditions = sample.conditions
        if (
            not conditions.running_set
            or not set(conditions.running_set) <= serials
        ):
            continue
        if assessment.allows(conditions.started_at):
            actual = instant_compliance(
                conditions, units=units, timezone=timezone
            )
            if actual is not None and (actual == 1.0) != (
                sample.duration_minutes == 0
            ):
                continue
        kept.append(sample)
    return kept


def _to_sample(row: AcStartupEpisode) -> EpisodeSample:
    """将开机事件行转换为训练样本。Args: row。"""
    duration = row.duration_minutes if row.duration_minutes is not None else 0
    return EpisodeSample(
        conditions=StartConditions(
            started_at=row.started_at,
            running_set=tuple(row.running_set),
            idle_minutes=row.idle_minutes,
            readings=row.readings,
        ),
        duration_minutes=duration,
    )

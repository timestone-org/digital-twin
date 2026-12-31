"""额外开机组合在已训练窗口内的事件覆盖度。"""

import uuid
from collections import Counter
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import (
    ac_startup_batch_crud,
    ac_startup_exclusion_crud,
)
from platform_server.apps.hvac.modeling.curation import curate
from platform_server.apps.hvac.modeling.evaluation import set_key
from platform_server.apps.hvac.modeling.features import EpisodeSample
from platform_server.apps.hvac.models import AcModel, AcStartupBatch
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.services.ac_event_observations import (
    read_event_batch,
)
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
    load_training_inputs,
)
from platform_server.apps.hvac.services.ac_workflow import (
    apply_startup_evidence,
    load_targets,
)
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
)
from platform_server.apps.modeling.services.hvac_training_run import (
    frozen_event_filter,
)


def training_window_counts(
    model: AcModel,
    batch: AcStartupBatch,
    samples: Sequence[EpisodeSample],
    units: Sequence[RoomUnit],
    timezone: str,
) -> Counter[str]:
    """按训练窗核对样本。

    Args: model, batch, samples, units, timezone。
    """
    start, end = _window(model, batch)
    window = [
        row for row in samples if start <= row.conditions.started_at < end
    ]
    kept = curate(window, units=units, timezone=timezone).kept
    if len(kept) != model.sample_count:
        raise TrainingRejected("原训练窗口的有效样本数已变化")
    return Counter(set_key(row.conditions.running_set) for row in kept)


def _window(model: AcModel, batch: AcStartupBatch) -> tuple[datetime, datetime]:
    """校验批次覆盖条件并返回模型的训练时间窗口。Args: model, batch。"""
    if (
        model.window_start is None
        or model.window_end is None
        or model.trained_at is None
        or batch.status != BATCH_STATUS_READY
        or batch.created_at > model.trained_at
        or batch.window_start != model.window_start
        or batch.window_end < model.window_end
        or batch.params_fingerprint != model.batch_fingerprint
        or batch.logic_version != model.batch_logic_version
    ):
        raise TrainingRejected("观测批次不能按原口径覆盖训练窗口")
    return model.window_start, model.window_end


async def _counts(
    session: AsyncSession,
    model: AcModel,
    timezone: str,
    run_id: uuid.UUID | None,
) -> Counter[str]:
    """统计指定模型训练窗口内各开机组合的有效事件数。

    Args: session, model, timezone, run_id。
    """
    rule = await frozen_event_filter(session, run_id) if run_id else None
    if rule is None:
        inputs = await load_training_inputs(
            session,
            model.room_id,
            timezone=timezone,
            precomputed_batch_id=model.precomputed_batch_id,
        )
        return training_window_counts(
            model, inputs.batch, inputs.samples, inputs.units, timezone
        )
    batch = await read_event_batch(
        session, model.room_id, model.precomputed_batch_id, timezone
    )
    start, end = _window(model, batch.batch)
    groups: list[str] = []
    for conditions, duration in batch.observations:
        if not start <= conditions.started_at < end:
            continue
        fact = batch.facts[conditions.started_at]
        if fact.outcome == OUTCOME_USABLE and rule.accepts(
            duration,
            is_excluded=fact.is_excluded,
            is_assessed=fact.is_assessed,
            is_consistent=fact.is_label_consistent,
        ):
            groups.append(fact.running_set)
    if len(groups) != model.sample_count:
        raise TrainingRejected("原训练窗口的有效样本数已变化")
    return Counter(groups[-rule.row_limit :] if rule.row_limit else groups)


type _Version = tuple[
    uuid.UUID | None,
    datetime | None,
    str | None,
    int | None,
    datetime | None,
    datetime | None,
    int | None,
    uuid.UUID,
    datetime,
    datetime,
    str,
    frozenset[datetime],
]


class ObservedCoverage:
    """查询指定模型在观测批次中的组合事件覆盖度计数。"""

    def __init__(self) -> None:
        """初始化观测覆盖度查询器。"""
        self._cache: dict[uuid.UUID, tuple[_Version, Counter[str]]] = {}

    async def counts(
        self, session: AsyncSession, model: AcModel, timezone: str
    ) -> Counter[str]:
        """按同一快照取数。Args: session, model, timezone。"""
        targets = await load_targets(session, model.id, timezone)
        room = targets.for_group("hvac_startup", []) if targets else None
        run_id = room.run_id if room else None
        if room:
            model = AcModel(
                id=model.id, room_id=model.room_id, trained_at=room.created_at
            )
            apply_startup_evidence(model, room)
        if model.precomputed_batch_id is None:
            batch = await ac_startup_batch_crud.find_current(
                session, model.room_id
            )
        else:
            batch = await ac_startup_batch_crud.get(
                session, model.precomputed_batch_id
            )
        if batch is None:
            raise TrainingRejected("未找到开机观测批次")
        excluded = await ac_startup_exclusion_crud.map_by_room(
            session, model.room_id
        )
        version: _Version = (
            run_id,
            model.trained_at,
            model.batch_fingerprint,
            model.batch_logic_version,
            model.window_start,
            model.window_end,
            model.sample_count,
            batch.id,
            batch.updated_at,
            batch.window_end,
            batch.status,
            frozenset(excluded),
        )
        cached = self._cache.get(model.id)
        if cached and cached[0] == version:
            return cached[1]
        counts = await _counts(session, model, timezone, run_id)
        self._cache[model.id] = (version, counts)
        return counts

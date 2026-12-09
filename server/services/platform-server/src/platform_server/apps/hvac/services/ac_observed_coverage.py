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
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
    load_training_inputs,
)
from platform_server.apps.hvac.startups import BATCH_STATUS_READY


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
    window = [
        row
        for row in samples
        if model.window_start <= row.conditions.started_at < model.window_end
    ]
    kept = curate(window, units=units, timezone=timezone).kept
    if len(kept) != model.sample_count:
        raise TrainingRejected("原训练窗口的有效样本数已变化")
    return Counter(set_key(row.conditions.running_set) for row in kept)


type _Version = tuple[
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
    """同模型、同批次及同排除清单复用计数。"""

    def __init__(self) -> None:
        self._cache: dict[uuid.UUID, tuple[_Version, Counter[str]]] = {}

    async def counts(
        self, session: AsyncSession, model: AcModel, timezone: str
    ) -> Counter[str]:
        """按同一快照取数。Args: session, model, timezone。"""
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
        inputs = await load_training_inputs(
            session,
            model.room_id,
            timezone=timezone,
            precomputed_batch_id=model.precomputed_batch_id,
        )
        counts = training_window_counts(
            model, inputs.batch, inputs.samples, inputs.units, timezone
        )
        self._cache[model.id] = (version, counts)
        return counts

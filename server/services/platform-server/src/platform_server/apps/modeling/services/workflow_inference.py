"""供平台其它业务读取、锁定并使用固定回归版本。"""

import sys
import uuid
from collections.abc import AsyncIterator, Collection
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.catalog import (
    MODELING_PUBLISH,
    MODELING_VIEW,
)
from platform_server.apps.modeling.crud import workflow_regression
from platform_server.apps.modeling.crud.workflow_regression import (
    lock_versions as lock_regressions,
)
from platform_server.apps.modeling.operators import (
    CHANNEL_BINARY,
    OperatorError,
)
from platform_server.apps.modeling.operators.hvac_default import (
    HvacStartupModel,
    StartupEvidence,
    StartupModelConfig,
)
from platform_server.apps.modeling.services.inference_task import (
    ArtifactIdentity,
)
from platform_server.apps.modeling.services.serving import entry_keys_of

__all__ = [
    "MODELING_PUBLISH",
    "MODELING_VIEW",
    "FrozenRegression",
    "HvacStartupModel",
    "OperatorError",
    "StartupEvidence",
    "StartupModelConfig",
    "lock_regressions",
    "regressions_by_id",
    "regressions_for_scope",
]


@dataclass(frozen=True)
class FrozenRegression:
    """可用于回归推理的固定版本及入口、制品元数据。"""

    id: uuid.UUID
    name: str
    version: int
    target_key: str | None
    columns: tuple[str, ...]
    serving: dict[str, object]
    artifact: ArtifactIdentity | None
    pipeline_id: uuid.UUID
    evaluation_mae: float | None
    evaluation_rmse: float | None


def _freeze(
    record: workflow_regression.RegressionRow,
) -> FrozenRegression | None:
    row, artifact = record
    try:
        columns = entry_keys_of(row.serving_json)
    except OperatorError:
        return None
    identity = None
    if row.serving_channel == CHANNEL_BINARY:
        if artifact is None:
            return None
        identity = ArtifactIdentity(
            artifact.object_key,
            artifact.digest,
            artifact.format_version,
            {key: str(value) for key, value in artifact.runtime_json.items()},
        )
    return FrozenRegression(
        row.id,
        row.name,
        row.version,
        row.target_key,
        columns,
        dict(row.serving_json),
        identity,
        row.pipeline_id,
        _error_metric(row.metrics_json.get("mae")),
        _error_metric(row.metrics_json.get("rmse")),
    )


def _error_metric(value: object) -> float | None:
    """读取版本评估中有限、非负的误差。Args: value。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if 0 <= value <= sys.float_info.max else None


async def regressions_for_scope(
    session: AsyncSession, source_key: str, scope: dict[str, str | int]
) -> AsyncIterator[FrozenRegression]:
    """按训练来源列出可推理的回归版本。Args: session, source_key, scope。"""
    async for record in workflow_regression.for_source(
        session, source_key, scope
    ):
        if (version := _freeze(record)) is not None:
            yield version


async def regressions_by_id(
    session: AsyncSession, version_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, FrozenRegression]:
    """批量解析绑定版本并排除失效制品。Args: session, version_ids。"""
    records = await workflow_regression.for_versions(session, version_ids)
    return {
        version.id: version
        for record in records
        if (version := _freeze(record)) is not None
    }

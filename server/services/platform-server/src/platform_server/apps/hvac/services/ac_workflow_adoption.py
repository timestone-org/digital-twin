"""从冻结工作流版本建立房间预测配置，复用工件和折外结果。"""

import asyncio
import uuid
from dataclasses import dataclass
from functools import partial

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.errors import ModelConfigInvalid
from platform_server.apps.hvac.model_statuses import MODEL_STATUS_READY
from platform_server.apps.hvac.modeling.features import FEATURE_VERSION
from platform_server.apps.hvac.modeling.training import TrainedModel
from platform_server.apps.hvac.models import AcModel
from platform_server.apps.hvac.schemas import AcModelCreateIn
from platform_server.apps.hvac.schemas.ac_workflow_binding import (
    AcWorkflowBindingIn,
    AcWorkflowBindingsIn,
)
from platform_server.apps.hvac.services.ac_model_trainer import (
    store_training_result,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_workflow import (
    WorkflowInference,
    save_bindings,
)
from platform_server.apps.hvac.services.sessions import Sessions
from platform_server.apps.modeling.services import artifact_io, artifact_store
from platform_server.apps.modeling.services.inference_task import (
    ArtifactIdentity,
)
from platform_server.apps.modeling.services.jsonshape import as_dict, as_list
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    HvacStartupModel,
    OperatorError,
    StartupEvidence,
    StartupModelConfig,
    regressions_by_id,
)


@dataclass(frozen=True)
class AdoptedStartup:
    trained: TrainedModel
    evidence: StartupEvidence


def _restore(
    payload: bytes,
    identity: ArtifactIdentity,
    config: RoomConfiguration,
    version: FrozenRegression,
) -> AdoptedStartup | ModelConfigInvalid:
    try:
        estimator = artifact_store.load(
            payload,
            digest=identity.digest,
            format_version=identity.version,
            runtime=identity.runtime,
        )
        operator = HvacStartupModel(StartupModelConfig())
        operator.load_fitted({"feature_keys": list(version.columns)})
        units = tuple(
            sorted(
                (bound.unit for bound in config.units),
                key=lambda unit: unit.serial,
            )
        )
        trained, evidence = operator.room_model(
            estimator, units, config.timezone
        )
        return AdoptedStartup(trained, evidence)
    except (
        artifact_store.ArtifactRejected,
        OperatorError,
        ValidationError,
    ) as error:
        return ModelConfigInvalid(f"无法采用该开机工件：{error}")


async def prepare_startup(
    sessions: Sessions,
    payload: AcModelCreateIn,
    timezone: str,
    inference: WorkflowInference,
) -> AdoptedStartup | None:
    version_id = payload.startup_workflow_version_id
    if version_id is None:
        return None
    async with sessions.session() as session:
        config = await load_configuration(
            session, payload.room_id, timezone=timezone, rules=ExtractionRules()
        )
        version = (await regressions_by_id(session, {version_id})).get(
            version_id
        )
    if version is None or version.artifact is None:
        raise ModelConfigInvalid("开机工作流版本不可用")
    _require_default(version, payload.room_id, config)
    try:
        async with asyncio.timeout(20):
            raw = await artifact_io.read_bytes(
                inference.store, version.artifact.key
            )
            return await inference.pool.calculate(
                partial(_restore, raw, version.artifact, config, version)
            )
    except (TimeoutError, artifact_store.ArtifactRejected) as error:
        raise ModelConfigInvalid("开机工作流工件暂不可读") from error


def _require_default(
    version: FrozenRegression, room_id: uuid.UUID, config: RoomConfiguration
) -> None:
    from_source = as_dict(version.serving.get("hvac_source"))
    steps = as_list(version.serving.get("steps"))
    if (
        from_source.get("room_id") != str(room_id)
        or from_source.get("configuration_fingerprint") != config.fingerprint()
    ):
        raise ModelConfigInvalid("开机工作流的房间或配置已变化")
    if (
        len(steps) != 1
        or as_dict(steps[0]).get("operator") != HvacStartupModel.CODE
    ):
        raise ModelConfigInvalid("房间预测配置需要提供区间的默认开机工作流版本")


async def apply_versions(
    session: AsyncSession,
    model: AcModel,
    payload: AcModelCreateIn,
    adopted: AdoptedStartup | None,
    timezone: str,
) -> None:
    bindings: list[AcWorkflowBindingIn] = []
    if payload.startup_workflow_version_id is not None and adopted is not None:
        await _install_startup(session, model, adopted, timezone)
        bindings.append(
            AcWorkflowBindingIn(
                kind="hvac_startup",
                model_version_id=payload.startup_workflow_version_id,
            )
        )
    if payload.shutdown_workflow_version_id:
        bindings.append(
            AcWorkflowBindingIn(
                kind="hvac_shutdown_loss",
                model_version_id=payload.shutdown_workflow_version_id,
            )
        )
    if bindings:
        await save_bindings(
            session,
            model.id,
            AcWorkflowBindingsIn(bindings=bindings),
            timezone=timezone,
            actor=model.created_by,
        )


async def _install_startup(
    session: AsyncSession,
    model: AcModel,
    adopted: AdoptedStartup,
    timezone: str,
) -> None:
    config = await load_configuration(
        session,
        model.room_id,
        timezone=timezone,
        rules=ExtractionRules(),
        should_lock_units=True,
    )
    evidence = adopted.evidence
    if (
        evidence.fingerprint != config.fingerprint()
        or evidence.half_life_days != model.half_life_days
    ):
        raise ModelConfigInvalid("房间配置或样本半衰期与冻结的工作流不一致")
    model.configuration_snapshot = config.snapshot()
    model.batch_fingerprint = evidence.batch_fingerprint
    model.batch_logic_version = evidence.logic_version
    model.precomputed_batch_id = (
        evidence.batch_id if evidence.is_precomputed else None
    )
    model.window_start, model.window_end = (
        evidence.window_start,
        evidence.window_end,
    )
    model.sample_count = evidence.sample_count
    model.feature_version = FEATURE_VERSION
    model.trained_at = evidence.trained_at
    await store_training_result(session, model, adopted.trained)
    model.status = MODEL_STATUS_READY

"""固定分析模型的绑定与推理，见达标时长 ADR-0010。"""

import asyncio
import json
import math
import uuid
from dataclasses import dataclass
from hashlib import sha256
from typing import Literal

from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import AppError
from lib.logging import get_logger
from lib.objectstore import ObjectStore
from platform_server.apps.hvac.crud import ac_model_crud, workflow_binding
from platform_server.apps.hvac.errors import ModelConfigInvalid, ModelNotFound
from platform_server.apps.hvac.modeling.curation import (
    MAX_NORMAL_DURATION_MINUTES,
)
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    StartConditions,
    build_row,
    feature_names,
    instant_compliance,
    prediction_conditions,
)
from platform_server.apps.hvac.models.ac_model import AcModel
from platform_server.apps.hvac.models.workflow_binding import (
    AcWorkflowBinding,
    AcWorkflowCombinationBinding,
)
from platform_server.apps.hvac.prediction_modes import (
    PredictionMode,
    includes_startup,
    require_shutdown,
    require_startup,
)
from platform_server.apps.hvac.schemas.ac_workflow_binding import (
    AcWorkflowBindingAssessmentOut,
    AcWorkflowBindingIn,
    AcWorkflowBindingOut,
    AcWorkflowBindingsIn,
    AcWorkflowCandidateOut,
    WorkflowKind,
    WorkflowRunningSet,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    RoomConfiguration,
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_trend import TREND_COLUMNS
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
)
from platform_server.apps.modeling.services.hvac_training_run import (
    trained_version_id,
)
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.apps.modeling.services.inference_task import ScoreRows
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
    lock_regressions,
    regressions_by_id,
    regressions_for_scope,
)

_TARGETS = {
    "hvac_startup": "duration_minutes",
    "hvac_shutdown": "hold_minutes",
    "hvac_shutdown_loss": "loss_minutes",
}
# 进程按需冷启动；留出装配工件和排队的时间，外层请求仍有独立预算。
_TIMEOUT_S = 8.0
_logger = get_logger("platform.hvac.workflow")
type _Scope = tuple[WorkflowKind, tuple[str, ...]]


class _Source(BaseModel):
    kind: WorkflowKind
    room_id: uuid.UUID
    serial: str | None
    running_set: WorkflowRunningSet | None = None
    precomputed_batch_id: uuid.UUID | None = None
    precomputed_batch_fingerprint: str | None = None
    precomputed_batch_logic_version: int | None = None
    configuration_fingerprint: str
    feature_version: int
    input_mode: Literal["snapshot", "trend_5m"] = "snapshot"


@dataclass(frozen=True)
class WorkflowInference:
    """执行已发布的模型，使用数据分析原有工作进程。"""

    pool: InferencePool
    store: ObjectStore

    async def estimate(
        self,
        target: FrozenRegression,
        configuration: RoomConfiguration,
        conditions: StartConditions,
    ) -> float | None:
        """返回有限的分钟数或让调用方使用内置结果。"""
        by_name = _features(configuration, conditions, target.columns)
        if not set(target.columns) <= by_name.keys():
            return None
        args = [
            value if math.isfinite(value) else None
            for value in (by_name[key] for key in target.columns)
        ]
        try:
            async with asyncio.timeout(_TIMEOUT_S):
                result = await self.pool.predict(
                    ScoreRows(target.serving, [(args, conditions.started_at)]),
                    target.artifact,
                    self.store,
                )
        except (AppError, ArtifactRejected, TimeoutError) as error:
            _logger.warning(
                "hvac_workflow_inference_fallback",
                "工作流推理不可用，回退到内置预测",
                model_version_id=str(target.id),
                reason=type(error).__name__,
            )
            return None
        value = result[0] if result else None
        return value if value is not None and math.isfinite(value) else None


def _features(
    configuration: RoomConfiguration,
    conditions: StartConditions,
    columns: tuple[str, ...],
) -> dict[str, float]:
    units = sorted(
        (unit.unit for unit in configuration.units),
        key=lambda unit: unit.serial,
    )
    values = build_row(
        prediction_conditions(
            conditions,
            should_keep_idle="instant_compliance" in columns,
        ),
        units=units,
        timezone=configuration.timezone,
    )
    by_name = dict(zip(feature_names(units), values, strict=True))
    if "instant_compliance" in columns:
        fact = instant_compliance(
            conditions, units=units, timezone=configuration.timezone
        )
        by_name["instant_compliance"] = float("nan") if fact is None else fact
    if conditions.shutdown_trend is not None:
        by_name.update(
            zip(TREND_COLUMNS, conditions.shutdown_trend, strict=True)
        )
    return by_name


@dataclass(frozen=True)
class WorkflowTargets:
    """同一房间配置下按精确范围选版本。"""

    configuration: RoomConfiguration
    targets: dict[_Scope, FrozenRegression]

    def for_group(
        self, kind: WorkflowKind, serials: list[str]
    ) -> FrozenRegression | None:
        """优先采用精确组合或单机版本，再用房间版本。"""
        return self.targets.get(
            (kind, tuple(sorted(serials)))
        ) or self.targets.get((kind, ()))

    def needs_loss_trend(self, serials: tuple[str, ...]) -> bool:
        """失标版本是否冻结五分钟趋势输入。Args: serials。"""
        target = self.for_group("hvac_shutdown_loss", list(serials))
        if target is None:
            return False
        return (
            _Source.model_validate(target.serving.get("hvac_source")).input_mode
            == "trend_5m"
        )


def _scope(item: AcWorkflowBindingIn) -> _Scope:
    serials = item.running_set or ((item.serial,) if item.serial else ())
    return item.kind, serials


def _read_binding(
    row: workflow_binding.WorkflowBindingRow,
) -> AcWorkflowBindingIn:
    if isinstance(row, AcWorkflowBinding):
        scope: dict[str, object] = {"serial": row.serial or None}
    else:
        scope = {"running_set": row.running_set}
    return AcWorkflowBindingIn.model_validate(
        {"kind": row.kind, "model_version_id": row.model_version_id, **scope}
    )


async def _bindings(
    session: AsyncSession, model_id: uuid.UUID
) -> list[AcWorkflowBindingIn]:
    rows = await workflow_binding.list_for_model(session, model_id)
    return sorted((_read_binding(row) for row in rows), key=_scope)


def _write_binding(
    model_id: uuid.UUID, item: AcWorkflowBindingIn, actor: str
) -> workflow_binding.WorkflowBindingRow:
    if item.running_set is not None:
        return AcWorkflowCombinationBinding(
            model_id=model_id,
            kind=item.kind,
            scope_digest=sha256(json.dumps(item.running_set).encode()).digest(),
            running_set=item.running_set,
            model_version_id=item.model_version_id,
            updated_by=actor,
        )
    return AcWorkflowBinding(
        model_id=model_id,
        kind=item.kind,
        serial=item.serial or "",
        model_version_id=item.model_version_id,
        updated_by=actor,
    )


def _check_binding_scope(
    item: AcWorkflowBindingIn,
    mode: PredictionMode | None,
    serving: set[tuple[str, ...]],
) -> None:
    """核对用途及服务组合。仅关机的组合由训练来源与房间成员核对。"""
    if item.kind == "hvac_startup":
        require_startup(mode)
    else:
        require_shutdown(mode)
    if (
        includes_startup(mode)
        and item.running_set is not None
        and item.running_set not in serving
    ):
        raise ModelConfigInvalid("工作流组合必须是当前模型的服务组合")


def _serving_groups(model: AcModel) -> set[tuple[str, ...]]:
    return {tuple(sorted(group)) for group in model.serving_sets}


async def list_bindings(
    session: AsyncSession,
    model_id: uuid.UUID,
    timezone: str,
    *,
    should_show_metadata: bool,
) -> list[AcWorkflowBindingOut]:
    """读取绑定及当前适用状态。"""
    model = await ac_model_crud.get(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    items = await _bindings(session, model_id)
    if not items:
        return []
    configuration = await load_configuration(
        session, model.room_id, timezone=timezone, rules=ExtractionRules()
    )
    versions = await regressions_by_id(
        session, {item.model_version_id for item in items}
    )
    return [
        _assessed_binding(
            item,
            versions.get(item.model_version_id),
            model,
            configuration,
            should_show_metadata=should_show_metadata,
        )
        for item in items
    ]


def _assessed_binding(
    item: AcWorkflowBindingIn,
    version: FrozenRegression | None,
    model: AcModel,
    configuration: RoomConfiguration,
    *,
    should_show_metadata: bool,
) -> AcWorkflowBindingOut:
    """以推理使用的规则评估绑定，不加载工件或读取现场数据。"""
    reason = None
    try:
        _validated_version(
            version, item, model, configuration, _serving_groups(model)
        )
    except ModelConfigInvalid as error:
        reason = error.message
    metadata = version if should_show_metadata else None
    assessment = AcWorkflowBindingAssessmentOut(
        is_eligible=reason is None,
        reason=reason,
        name=metadata.name if metadata else None,
        version=metadata.version if metadata else None,
        pipeline_id=metadata.pipeline_id if metadata else None,
    )
    return AcWorkflowBindingOut.model_validate(
        {**item.model_dump(), "assessment": assessment}
    )


async def list_candidates(
    session: AsyncSession, model_id: uuid.UUID, timezone: str
) -> list[AcWorkflowCandidateOut]:
    """列出当前配置可以选择的发布版本。"""
    model = await ac_model_crud.get(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    configuration = await load_configuration(
        session,
        model.room_id,
        timezone=timezone,
        rules=ExtractionRules(),
    )
    candidates = regressions_for_scope(
        session,
        "hvac_source",
        {
            "room_id": str(model.room_id),
            "configuration_fingerprint": configuration.fingerprint(),
            "feature_version": FEATURE_VERSION,
        },
    )
    result: list[AcWorkflowCandidateOut] = []
    serving = _serving_groups(model)
    async for row in candidates:
        try:
            source = _Source.model_validate(row.serving.get("hvac_source"))
            item = AcWorkflowBindingIn(
                kind=source.kind,
                serial=source.serial,
                running_set=source.running_set,
                model_version_id=row.id,
            )
            _check_binding_scope(item, model.prediction_mode, serving)
            _validate_source(row, item, model, configuration)
        except (ModelConfigInvalid, ValidationError):
            continue
        result.append(_candidate_out(row, item))
    return result


def _candidate_out(
    version: FrozenRegression, item: AcWorkflowBindingIn
) -> AcWorkflowCandidateOut:
    """提供作用范围、可编辑工作流和该版本冻结的评估。"""
    return AcWorkflowCandidateOut(
        kind=item.kind,
        serial=item.serial,
        running_set=item.running_set,
        model_version_id=version.id,
        name=version.name,
        version=version.version,
        pipeline_id=version.pipeline_id,
        evaluation_mae=version.evaluation_mae,
        evaluation_rmse=version.evaluation_rmse,
    )


async def save_bindings(
    session: AsyncSession,
    model_id: uuid.UUID,
    payload: AcWorkflowBindingsIn,
    *,
    timezone: str,
    actor: str,
) -> list[AcWorkflowBindingOut]:
    """验证整组后替换，模型行锁串行化并发保存。"""
    model = await ac_model_crud.lock(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    configuration = await load_configuration(
        session,
        model.room_id,
        timezone=timezone,
        rules=ExtractionRules(),
    )
    keys = {_scope(item) for item in payload.bindings}
    if len(keys) != len(payload.bindings):
        raise ModelConfigInvalid("同一预测范围和用途只能绑定一个工作流版本")
    serving = _serving_groups(model)
    for item in payload.bindings:
        _check_binding_scope(item, model.prediction_mode, serving)
    version_ids = {item.model_version_id for item in payload.bindings}
    await lock_regressions(session, version_ids)
    versions = await regressions_by_id(session, version_ids)
    for item in payload.bindings:
        _validated_version(
            versions.get(item.model_version_id),
            item,
            model,
            configuration,
            serving,
        )
    await workflow_binding.replace(
        session,
        model_id,
        [_write_binding(model_id, item, actor) for item in payload.bindings],
    )
    return [
        _assessed_binding(
            item,
            versions.get(item.model_version_id),
            model,
            configuration,
            should_show_metadata=False,
        )
        for item in sorted(payload.bindings, key=_scope)
    ]


async def bind_training_result(
    session: AsyncSession, model: AcModel, configuration: RoomConfiguration
) -> None:
    """绑定本次训练版本。Args: session, model, configuration。"""
    if model.training_pipeline_id is None:
        return
    if (
        model.workflow_run_id is None
        or model.workflow_dispatch_id != model.training_dispatch_id
    ):
        raise ModelConfigInvalid("当前训练没有对应的工作流运行")
    version_id = await trained_version_id(session, model.workflow_run_id)
    if version_id is None:
        raise ModelConfigInvalid("本次工作流训练没有生成可用版本")
    await lock_regressions(session, {version_id})
    frozen = (await regressions_by_id(session, {version_id})).get(version_id)
    if frozen is None:
        raise ModelConfigInvalid("本次工作流的产物不可用于预测")
    source = _Source.model_validate(frozen.serving.get("hvac_source"))
    item = AcWorkflowBindingIn(
        kind="hvac_startup",
        serial=source.serial,
        running_set=source.running_set,
        model_version_id=version_id,
    )
    _validated_version(
        frozen, item, model, configuration, _serving_groups(model)
    )
    await session.merge(_write_binding(model.id, item, model.created_by))


async def load_targets(
    session: AsyncSession, model_id: uuid.UUID, timezone: str
) -> WorkflowTargets | None:
    """读取可用绑定，配置变化或归档时自动回到内置预测。"""
    bindings = await _bindings(session, model_id)
    if not bindings:
        return None
    model = await ac_model_crud.get(session, model_id)
    if model is None:
        return None
    return await _room_targets(session, model, timezone, bindings)


async def shutdown_trial_targets(
    session: AsyncSession, model_id: uuid.UUID, timezone: str
) -> WorkflowTargets:
    """取关机试算的房间配置；未绑定工作流时可按历史观测估计。"""
    model = await ac_model_crud.get(session, model_id)
    if model is None:
        raise ModelNotFound("模型不存在")
    require_shutdown(model.prediction_mode)
    bindings = await _bindings(session, model_id)
    return await _room_targets(session, model, timezone, bindings)


async def _room_targets(
    session: AsyncSession,
    model: AcModel,
    timezone: str,
    bindings: list[AcWorkflowBindingIn],
) -> WorkflowTargets:
    configuration = await load_configuration(
        session,
        model.room_id,
        timezone=timezone,
        rules=ExtractionRules(),
    )
    resolved: dict[_Scope, FrozenRegression] = {}
    if not bindings:
        return WorkflowTargets(configuration, resolved)
    serving = _serving_groups(model)
    versions = await regressions_by_id(
        session, {item.model_version_id for item in bindings}
    )
    for item in bindings:
        try:
            resolved[_scope(item)] = _validated_version(
                versions.get(item.model_version_id),
                item,
                model,
                configuration,
                serving,
            )
        except ModelConfigInvalid:
            continue
    return WorkflowTargets(configuration, resolved)


def _validated_version(
    version: FrozenRegression | None,
    item: AcWorkflowBindingIn,
    model: AcModel,
    configuration: RoomConfiguration,
    serving: set[tuple[str, ...]],
) -> FrozenRegression:
    _check_binding_scope(item, model.prediction_mode, serving)
    if version is None:
        raise ModelConfigInvalid(
            "固定版本已归档、未发布或推理制品不可用，请选择可用版本"
        )
    _validate_source(version, item, model, configuration)
    return version


def _validate_source(
    version: FrozenRegression,
    item: AcWorkflowBindingIn,
    model: AcModel,
    configuration: RoomConfiguration,
) -> None:
    if version.target_key != _TARGETS[item.kind]:
        raise ModelConfigInvalid("模型的预测目标与空调用途不一致")
    try:
        source = _Source.model_validate(version.serving.get("hvac_source"))
    except ValidationError as error:
        raise ModelConfigInvalid(
            "模型版本没有可核对的空调工作流训练来源"
        ) from error
    if (
        source.room_id != model.room_id
        or source.kind != item.kind
        or source.serial != item.serial
        or source.running_set != item.running_set
    ):
        raise ModelConfigInvalid("房间、运行组合或用途与训练来源不匹配")
    if source.feature_version != FEATURE_VERSION:
        raise ModelConfigInvalid("工作流特征版本已过期，请重新训练")
    if source.configuration_fingerprint != configuration.fingerprint():
        raise ModelConfigInvalid(
            "房间成员、数据源、达标范围或时区已变化，请按当前配置重新训练"
        )
    if source.kind == "hvac_startup":
        _validate_startup_batch(source, model)
    if not set(_scope(item)[1]) <= {
        bound.unit.serial for bound in configuration.units
    }:
        raise ModelConfigInvalid("预测范围内的机组必须具有房间内的数据源绑定")
    _validate_columns(version, source, configuration)


def _validate_columns(
    version: FrozenRegression, source: _Source, configuration: RoomConfiguration
) -> None:
    units = sorted(
        (unit.unit for unit in configuration.units),
        key=lambda unit: unit.serial,
    )
    allowed = set(feature_names(units))
    if source.kind == "hvac_startup":
        allowed.add("instant_compliance")
    if source.input_mode == "trend_5m":
        if source.kind != "hvac_shutdown_loss":
            raise ModelConfigInvalid("五分钟趋势只适用于首次失标预测")
        allowed.update(TREND_COLUMNS)
    columns = version.columns
    if (
        not columns
        or len(set(columns)) != len(columns)
        or not set(columns) <= allowed
    ):
        raise ModelConfigInvalid("分析模型的入口列与空调读数不匹配")


def _validate_startup_batch(source: _Source, model: AcModel) -> None:
    """已计算标签模式下，内置区间和工作流必须使用同一批标签。"""
    if source.precomputed_batch_id != model.precomputed_batch_id:
        raise ModelConfigInvalid("工作流与房间模型必须使用同一已计算开机批次")
    if source.precomputed_batch_id is None:
        return
    if (
        source.precomputed_batch_fingerprint != model.batch_fingerprint
        or source.precomputed_batch_logic_version != model.batch_logic_version
    ):
        raise ModelConfigInvalid("工作流的开机批次出处与房间模型不匹配")


def supported_startup(value: float | None, lower: float, upper: float) -> bool:
    """仅允许工作流给出位于现有区间内的非零正常达标时长。"""
    return (
        value is not None
        and 0 < value <= MAX_NORMAL_DURATION_MINUTES
        and lower <= value <= upper
    )

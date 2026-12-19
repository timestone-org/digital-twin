"""模型版本与绑定的读写。事务边界在这一层。"""

import asyncio
import uuid
from dataclasses import dataclass, replace
from functools import partial
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from uuid_utils.compat import uuid7

from lib.objectstore import ObjectStore
from platform_server.apps.dataset.services import formula_usage
from platform_server.apps.modeling.crud import management_queries as query_crud
from platform_server.apps.modeling.crud import management_state as state_crud
from platform_server.apps.modeling.crud import (
    model_artifact_crud,
    model_version_crud,
    node_run_crud,
    pipeline_crud,
)
from platform_server.apps.modeling.errors import (
    ModelVersionInUse,
    ModelVersionNotFound,
    RunNotPublishable,
)
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelingModelArtifact,
    ModelingModelVersion,
    ModelingRuleVersion,
    ModelVersion,
)
from platform_server.apps.modeling.protocols import ModelTask, ServingChannel
from platform_server.apps.modeling.schemas import (
    ModelBindingImpactOut,
    ModelBindingOut,
    ModelBindingUpdateIn,
    ModelBindingUsageOut,
    ModelFormulaOut,
    ModelVersionCreateIn,
    ModelVersionOut,
    ModelVersionSummaryOut,
    ModelVersionUpdateIn,
    ParamMapOut,
)
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import (
    artifact_cleanup,
    artifact_io,
    artifact_store,
    binding_service,
    formula_registration,
    model_folder,
    serving,
)
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.graph_walk import (
    downstream_of,
    source_table_codes,
)
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_text,
    as_texts,
)
from platform_server.apps.modeling.services.management_guard import (
    require_active_instance,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.publish_service import (
    Publishable,
    graph_of_run,
    inspect_run,
    model_artifact,
    model_nodes_of,
    require_publishable_run,
    require_version,
)
from platform_server.apps.modeling.services.version_fingerprint import (
    fingerprint,
)
from platform_server.settings import API_PREFIX

if TYPE_CHECKING:
    from platform_server.apps.modeling.services.inference_pool import (
        InferencePool,
    )
    from platform_server.apps.modeling.services.run_pool import NodePool

# 模型版本冻结的评估指标来源
PUBLISHED_METRIC_OPERATORS = frozenset(
    {
        "regression_metrics",
        "classification_metrics",
        "anomaly_distance",
        "anomaly_model",
    }
)


@dataclass(frozen=True)
class RunSnapshot:
    id: uuid.UUID
    pipeline_id: uuid.UUID
    row_count: int | None
    graph_snapshot: dict[str, Any]


@dataclass(frozen=True)
class VersionSource:
    run: RunSnapshot
    records: dict[str, NodeRecord]
    graph: PipelineGraph


@dataclass(frozen=True)
class PreparedVersion:
    draft: "_Draft"
    artifact: dict[str, Any]

    @property
    def object_key(self) -> str:
        return as_text(self.artifact.get("object_key"))


async def load_version_source(
    session: AsyncSession, run_id: uuid.UUID
) -> VersionSource:
    run = await require_publishable_run(session, run_id)
    return VersionSource(
        run=RunSnapshot(
            run.id, run.pipeline_id, run.row_count, run.graph_snapshot
        ),
        records=await _records_of(session, run.id),
        graph=graph_of_run(run),
    )


async def prepare_version(
    source: VersionSource,
    payload: ModelVersionCreateIn,
    actor: Actor,
    store: ObjectStore | None,
    *,
    inference: "InferencePool | None" = None,
    pool: "NodePool | None" = None,
) -> PreparedVersion:
    """准备产物并校验可服务性。

    Args: source, payload, actor, store, inference, pool。
    """
    version_id = uuid7()
    verdict, promoted = await _inspect_and_promote(
        store,
        source,
        version_id,
        executors=_InspectExecutors(inference=inference, pool=pool),
    )
    try:
        draft = _Draft(
            version_id=version_id,
            version=0,
            run=source.run,
            payload=payload,
            actor=actor,
            verdict=verdict,
            metrics=_metrics_of(source.graph, source.records),
        )
    except Exception:
        await artifact_cleanup.discard(
            store, as_text(promoted.get("object_key"))
        )
        raise
    return PreparedVersion(draft=draft, artifact=promoted)


async def save_prepared_version(
    session: AsyncSession,
    prepared: PreparedVersion,
    *,
    is_reusing_existing: bool = False,
    store: ObjectStore | None = None,
) -> ModelVersionOut:
    """落版本行与产物行；搬好却没用上的字节在提交后删掉。

    Args: session, prepared, is_reusing_existing, store。
    """
    draft = prepared.draft
    unused = prepared.object_key
    version = await model_version_crud.next_version(
        session, draft.run.pipeline_id
    )
    await require_active_instance(session, draft.run.pipeline_id)
    if is_reusing_existing:
        existing = await model_version_crud.get_by_run(session, draft.run.id)
        if existing is not None:
            artifact_cleanup.discard_after_commit(session, store, unused)
            return await get_version(session, existing.id)
    await require_publishable_run(session, draft.run.id)
    draft = replace(draft, version=version)
    row = model_version_crud.add(session, _version_row(draft))
    await session.flush()
    if draft.verdict.is_servable and prepared.artifact:
        model_artifact_crud.add(
            session, _artifact_row(draft.version_id, prepared.artifact)
        )
    else:
        artifact_cleanup.discard_after_commit(session, store, unused)
    await session.flush()
    return await get_version(session, row.id)


@dataclass(frozen=True)
class _Draft:
    """要落成一行版本的一整包。打成一包是因为形参上限是 5。"""

    version_id: uuid.UUID
    version: int
    run: RunSnapshot
    payload: ModelVersionCreateIn
    actor: Actor
    verdict: Publishable
    metrics: dict[str, Any]


def _version_row(draft: _Draft) -> ModelVersion:
    """一行不可变的模型版本。

    ⚠ 版本 id 是**外面铸好的**：通道 B 的对象键按它拼，而字节要在这一行落库
    之前就搬到位。
    Args: draft。
    """
    verdict = draft.verdict
    if not verdict.target_key and verdict.task not in {
        "anomaly_detection",
        "rule_calculation",
    }:
        raise RunNotPublishable(verdict.reason or "这次运行没有有效的预测目标")
    model = (
        ModelingRuleVersion
        if verdict.task == "rule_calculation"
        else ModelingModelVersion
    )
    return model(
        id=draft.version_id,
        pipeline_id=draft.run.pipeline_id,
        run_id=draft.run.id,
        version=draft.version,
        name=draft.payload.name,
        algo=verdict.algo or "unknown",
        task=verdict.task or "regression",
        servable=verdict.is_servable,
        serving_channel=verdict.channel,
        unservable_reason=verdict.reason or None,
        serving_json=verdict.serving,
        signature_json=verdict.signature,
        feature_keys=list(verdict.feature_keys),
        target_key=verdict.target_key,
        metrics_json=draft.metrics,
        fingerprint_json=fingerprint(
            draft.run.row_count, _table_codes_of(draft.run)
        ),
        description=draft.payload.description,
        created_by=draft.actor.user_id,
        created_by_name=draft.actor.name,
    )


def _refused_if(verdict: Publishable, reason: str) -> Publishable:
    """产物那一侧的理由**盖过**图那一侧的结论。

    ⚠ 顺序不能反：字节取不回来时，图看上去仍然完全正常，`inspect_run` 会给出
    一个「可上线」——而那个版本上线后每一格都是空的。
    Args: verdict, reason。
    """
    if not reason:
        return verdict
    return Publishable(
        is_servable=False,
        reason=reason,
        serving={},
        feature_keys=(),
        target_key=verdict.target_key,
        algo=verdict.algo,
        task=verdict.task,
        channel=verdict.channel,
    )


@dataclass(frozen=True)
class _InspectExecutors:
    """二进制产物核验与发布试算用的隔离执行器。"""

    inference: "InferencePool | None" = None
    pool: "NodePool | None" = None


def inspect_binary_run(
    graph: PipelineGraph,
    records: dict[str, NodeRecord],
    meta: dict[str, Any],
    payload: bytes,
) -> tuple[Publishable, bool]:
    """在独立工作进程内核验二进制产物并完成发布试算（ADR-0048）。

    Args: graph, records, meta, payload。
    """
    raw_version = meta.get("format_version")
    format_version = (
        raw_version
        if isinstance(raw_version, int) and not isinstance(raw_version, bool)
        else 0
    )
    try:
        estimator = artifact_store.load(
            payload,
            digest=as_text(meta.get("digest")),
            format_version=format_version,
            runtime={
                key: str(value)
                for key, value in as_dict(meta.get("runtime")).items()
            },
        )
    except ArtifactRejected as error:
        return (
            _refused_if(inspect_run(graph, records, None), str(error)),
            False,
        )
    return inspect_run(graph, records, estimator), True


async def _run_binary_inspection(
    source: VersionSource,
    meta: dict[str, Any],
    payload: bytes,
    executors: _InspectExecutors,
) -> tuple[Publishable, bool]:
    """将二进制校验与试算投递至进程池；无池时退回工作线程，避免阻塞事件循环。"""
    work = partial(
        inspect_binary_run, source.graph, source.records, meta, payload
    )
    if executors.inference is not None:
        return await executors.inference.calculate(work)
    if executors.pool is not None:
        return await executors.pool.run(work)
    return await asyncio.to_thread(work)


async def _inspect_and_promote(
    store: ObjectStore | None,
    source: VersionSource,
    version_id: uuid.UUID,
    *,
    executors: _InspectExecutors,
) -> tuple[Publishable, dict[str, Any]]:
    """检查运行可服务性；通道 B 离开事件循环验完字节后再搬到版本自己的键下。"""
    meta = model_artifact(source.graph, source.records)
    if not meta:
        return inspect_run(source.graph, source.records, None), {}
    if store is None:
        return (
            _refused_if(
                inspect_run(source.graph, source.records, None),
                "本部署没有配对象存储，二进制模型上不了线",
            ),
            {},
        )
    try:
        payload = await artifact_io.read_bytes(
            store, as_text(meta.get("object_key"))
        )
    except ArtifactRejected as error:
        return (
            _refused_if(
                inspect_run(source.graph, source.records, None), str(error)
            ),
            {},
        )
    verdict, is_valid = await _run_binary_inspection(
        source, meta, payload, executors
    )
    if not is_valid:
        return verdict, {}
    try:
        promoted = await artifact_io.promote(
            store, meta, artifact_store.model_key(str(version_id))
        )
    except ArtifactRejected as error:
        return _refused_if(verdict, str(error)), {}
    return verdict, promoted


def _artifact_row(
    version_id: uuid.UUID, meta: dict[str, Any]
) -> ModelingModelArtifact:
    return ModelingModelArtifact(
        model_version_id=version_id,
        object_key=as_text(meta.get("object_key")),
        digest=as_text(meta.get("digest")),
        size_bytes=int(meta.get("size_bytes") or 0),
        format_version=int(meta.get("format_version") or 0),
        runtime_json=as_dict(meta.get("runtime")),
    )


async def register_formula(
    session: AsyncSession, *, version_id: uuid.UUID, fx_code: str, actor: Actor
) -> ModelFormulaOut:
    """一键把一个版本注册成库公式并绑上。两件事在同一个事务里。

    Args: session, version_id, fx_code, actor。
    """
    registered = await formula_registration.register_formula(
        session, version_id=version_id, fx_code=fx_code, actor=actor
    )
    return ModelFormulaOut(
        formula=registered.formula,
        binding=to_binding_out(registered.binding, is_orphaned=False),
    )


async def update_version_metadata(
    session: AsyncSession,
    *,
    version_id: uuid.UUID,
    payload: ModelVersionUpdateIn,
) -> ModelVersionOut:
    """修改版本名称、说明和文件夹。Args: session, version_id, payload。"""
    row = await require_version(session, version_id)
    if payload.name is not None:
        row.name = payload.name
    if "description" in payload.model_fields_set:
        row.description = payload.description
    if "folder_id" in payload.model_fields_set:
        if payload.folder_id is not None:
            await model_folder.require_folder(session, payload.folder_id)
        row.folder_id = payload.folder_id
    await session.flush()
    return await get_version(session, row.id)


async def get_version(
    session: AsyncSession, version_id: uuid.UUID
) -> ModelVersionOut:
    """版本详情。

    Args: session, version_id。
    """
    row = await require_version(session, version_id)
    instances = await query_crud.instance_ids(session, [row.pipeline_id])
    deployments = await query_crud.deployment_counts(session, [row.id])
    return _to_version_out(row).model_copy(
        update={
            "instance_id": (
                row.pipeline_id if row.pipeline_id in instances else None
            ),
            "deployment_count": deployments.get(row.id, 0),
            "deployments_url": (
                f"{API_PREFIX}/modeling-model-versions/" f"{row.id}/deployments"
            ),
        }
    )


async def retire_version(session: AsyncSession, version_id: uuid.UUID) -> None:
    """退役一个版本。还有绑定指着它时 409。

    Args: session, version_id。
    """
    row = await require_version(session, version_id)
    await pipeline_crud.lock(session, row.pipeline_id)
    await state_crud.lock_instance(session, row.pipeline_id)
    locked = await state_crud.lock_version(session, row.id)
    if locked is None:
        raise ModelVersionNotFound("模型版本不存在")
    if await state_crud.version_references(
        session, row.id
    ) or await state_crud.version_history_references(session, row.id):
        raise ModelVersionInUse("模型版本仍被部署、公式或切换历史引用")
    await model_version_crud.delete(session, locked)
    try:
        await session.flush()
    except IntegrityError as error:
        if "fk_hvac_workflow_bindings_version" not in str(error.orig):
            raise
        raise ModelVersionInUse(
            "模型版本仍用于空调预测，请先解除绑定"
        ) from error


async def retire_version_command(
    session: AsyncSession,
    version_id: uuid.UUID,
    store: ObjectStore | None = None,
) -> CommandResourceOut:
    """退役一个版本，提交后连它在对象存储里的字节一起删。

    Args: session, version_id, store。
    """
    await retire_version(session, version_id)
    artifact_cleanup.discard_after_commit(
        session, store, artifact_store.model_key(str(version_id))
    )
    return CommandResourceOut(id=version_id)


async def bind(
    session: AsyncSession, *, draft: binding_service.BindingDraft, actor: Actor
) -> ModelBindingOut:
    """建一条绑定。

    Args: session, draft, actor。
    """
    row = await binding_service.create_binding(
        session, draft=draft, actor=actor
    )
    return to_binding_out(row, is_orphaned=False)


async def update_binding(
    session: AsyncSession,
    *,
    binding_id: uuid.UUID,
    payload: ModelBindingUpdateIn,
    actor: Actor,
) -> ModelBindingImpactOut:
    """换版本 / 启停，回执带影响面。

    Args: session, binding_id, payload, actor。
    """
    version_id = payload.model_version_id
    is_enabled = payload.is_enabled
    is_remap_confirmed = payload.is_remap_confirmed
    row = await binding_service.require_binding(session, binding_id)
    if version_id is not None:
        row = await binding_service.rebind(
            session,
            binding_id=binding_id,
            version_id=version_id,
            actor=actor,
            is_remap_confirmed=is_remap_confirmed,
        )
    if is_enabled is not None:
        row = await binding_service.set_enabled(
            session, binding_id=binding_id, is_enabled=is_enabled, actor=actor
        )
    usages = await formula_usage.find_usages(session, row.fx_code)
    return ModelBindingImpactOut(
        **to_binding_out(row, is_orphaned=False).model_dump(),
        usages=[
            ModelBindingUsageOut(
                table_code=item.table_code, column_key=item.column_key
            )
            for item in usages
        ],
    )


async def _records_of(
    session: AsyncSession, run_id: uuid.UUID
) -> dict[str, NodeRecord]:
    """逐节点取回发布要用的三样东西。

    Args: session, run_id。
    """
    rows = await node_run_crud.list_by_run(session, run_id)
    return {
        row.node_id: NodeRecord(
            preview=as_dict(row.preview_json),
            fitted=row.fitted_json,
            io=as_dict(row.io_json),
            artifact=row.artifact_json,
        )
        for row in rows
    }


def published_metrics_of(
    graph: PipelineGraph, records: dict[str, NodeRecord]
) -> dict[str, Any]:
    """发布时冻结的指标。找不到评估节点时给空字典，不编数。

    ⚠ 判据必须兼看算子与图连通性：五个评估算子输出端口都叫 `metrics`，
    只认端口会把残差统计量冻成模型指标；不查连通性会在多模型或孤立评估节点上
    把别的模型的指标张冠李戴（docs/MODELING_RESULT_VIEW_DESIGN.md R-19）。
    ⚠ 按图上的节点序走，不按记录字典序：同一次运行两次发布要冻出同一份指标。
    Args: graph, records。
    """
    model_nodes = model_nodes_of(graph)
    allowed = downstream_of(graph, model_nodes[0]) if model_nodes else None
    for node in graph.nodes:
        if node.operator not in PUBLISHED_METRIC_OPERATORS:
            continue
        if allowed is not None and node.id not in allowed:
            continue
        record = records.get(node.id)
        if record is None:
            continue
        preview = as_dict(record.preview.get("metrics"))
        found = as_dict(preview.get("metrics"))
        if found:
            return found
    return {}


_metrics_of = published_metrics_of


def _table_codes_of(run: Any) -> list[str]:
    """这次运行用到的台账，与流水线的来源台账同一份口径。Args: run。"""
    return list(source_table_codes(graph_of_run(run)))


def to_version_summary(row: ModelVersion) -> ModelVersionSummaryOut:
    return ModelVersionSummaryOut(
        id=row.id,
        pipeline_id=row.pipeline_id,
        run_id=row.run_id,
        version=row.version,
        name=row.name,
        algo=row.algo,
        task=cast("ModelTask", row.task),
        is_servable=row.servable,
        serving_channel=cast("ServingChannel", row.serving_channel),
        unservable_reason=row.unservable_reason,
        feature_keys=as_texts(row.feature_keys),
        target_key=row.target_key,
        created_by_name=row.created_by_name,
        created_at=row.created_at,
        archived_at=row.archived_at,
        folder_id=row.folder_id,
    )


def _to_version_out(row: ModelVersion) -> ModelVersionOut:
    return ModelVersionOut(
        **to_version_summary(row).model_dump(),
        metrics={
            key: _as_number(value)
            for key, value in as_dict(row.metrics_json).items()
        },
        signature=as_dict(row.signature_json),
        has_legacy_utc_time_features=serving.has_legacy_utc_time_features(
            as_dict(row.serving_json)
        ),
        fingerprint=as_dict(row.fingerprint_json),
        description=row.description,
    )


def _as_number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def to_binding_out(
    row: ModelingBinding, *, is_orphaned: bool
) -> ModelBindingOut:
    return ModelBindingOut(
        id=row.id,
        fx_code=row.fx_code,
        model_version_id=row.model_version_id,
        param_map=[
            ParamMapOut(
                param=str(as_dict(item).get("param", "")),
                feature=str(as_dict(item).get("feature", "")),
            )
            for item in row.param_map_json
        ],
        is_enabled=row.is_enabled,
        is_orphaned=is_orphaned,
        created_by_name=row.created_by_name,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )

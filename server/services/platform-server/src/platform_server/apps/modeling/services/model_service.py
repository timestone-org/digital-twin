"""提供模型版本与公式绑定的读写服务。"""

import asyncio
import sys
import uuid
from dataclasses import dataclass, replace
from functools import partial
from typing import TYPE_CHECKING, Any, cast

import numpy
import sklearn
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from uuid_utils.compat import uuid7

from lib.db import classify_db_error
from lib.objectstore import ObjectStore
from platform_server.apps.dataset.services import (
    formula_library,
    formula_usage,
)
from platform_server.apps.hvac.services import has_workflow_version_bindings
from platform_server.apps.modeling.crud import (
    binding_crud,
    model_artifact_crud,
    model_version_crud,
    node_run_crud,
    pipeline_crud,
)
from platform_server.apps.modeling.crud import management_queries as query_crud
from platform_server.apps.modeling.crud import management_state as state_crud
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
from platform_server.settings import API_PREFIX

if TYPE_CHECKING:
    from platform_server.apps.modeling.services.inference_pool import (
        InferencePool,
    )
    from platform_server.apps.modeling.services.run_pool import NodePool

FINGERPRINT_FORMAT_VERSION = "1.0"  # 训练指纹格式版本
PUBLISHED_METRIC_OPERATORS = frozenset(  # 发布指标来源算子
    {
        "regression_metrics",
        "classification_metrics",
        "anomaly_distance",
        "anomaly_model",
    }
)
_HVAC_BINDING_FKS = frozenset(  # 空调预测绑定模型版本的外键约束名
    {
        "fk_hvac_workflow_bindings_version",
        "fk_hvac_workflow_combos_version",
    }
)


@dataclass(frozen=True)
class RunSnapshot:
    """记录发布模型版本所需的运行快照信息。"""

    id: uuid.UUID
    pipeline_id: uuid.UUID
    row_count: int | None
    graph_snapshot: dict[str, Any]


@dataclass(frozen=True)
class VersionSource:
    """封装发布模型版本所需的运行、节点记录与图定义。"""

    run: RunSnapshot
    records: dict[str, NodeRecord]
    graph: PipelineGraph


@dataclass(frozen=True)
class PreparedVersion:
    """封装已完成校验的待落库版本草稿与产物元信息。"""

    draft: "_Draft"
    artifact: dict[str, Any]

    @property
    def object_key(self) -> str:
        """返回准备产物对应的对象键。"""
        return as_text(self.artifact.get("object_key"))


async def load_version_source(
    session: AsyncSession,
    run_id: uuid.UUID,
    *,
    should_check_existing: bool = True,
) -> VersionSource:
    """读取发布版本所需的运行快照与节点记录。

    Args: session, run_id, should_check_existing。
    """
    run = await require_publishable_run(
        session, run_id, should_check_existing=should_check_existing
    )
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
    """准备版本产物并校验可服务性。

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
            metrics=published_metrics_of(source.graph, source.records),
        )
    except Exception:
        await artifact_cleanup.discard(
            store, as_text(promoted.get("object_key"))
        )
        raise
    return PreparedVersion(draft=draft, artifact=promoted)


async def save_prepared_row(
    session: AsyncSession,
    prepared: PreparedVersion,
    *,
    is_reusing_existing: bool = False,
    store: ObjectStore | None = None,
) -> ModelVersion:
    """保存已准备的模型版本及产物记录并返回 ORM 版本对象。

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
            return existing
    await require_publishable_run(
        session,
        draft.run.id,
        should_check_existing=not is_reusing_existing,
    )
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
    return row


async def save_prepared_version(
    session: AsyncSession,
    prepared: PreparedVersion,
    *,
    is_reusing_existing: bool = False,
    store: ObjectStore | None = None,
) -> ModelVersionOut:
    """保存已准备的模型版本及产物记录，并清理未使用的对象。

    Args: session, prepared, is_reusing_existing, store。
    """
    row = await save_prepared_row(
        session,
        prepared,
        is_reusing_existing=is_reusing_existing,
        store=store,
    )
    return await present_version(session, row)


@dataclass(frozen=True)
class _Draft:
    """封装创建模型版本记录所需的字段。"""

    version_id: uuid.UUID
    version: int
    run: RunSnapshot
    payload: ModelVersionCreateIn
    actor: Actor
    verdict: Publishable
    metrics: dict[str, Any]


def _version_row(draft: _Draft) -> ModelVersion:
    """构造待落库的模型版本记录。Args: draft。"""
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
    """在存在拒绝原因时将发布结论转为不可服务。Args: verdict, reason。"""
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
    """封装二进制产物核验与发布试算所用的执行器。"""

    inference: "InferencePool | None" = None
    pool: "NodePool | None" = None


def inspect_binary_run(
    graph: PipelineGraph,
    records: dict[str, NodeRecord],
    meta: dict[str, Any],
    payload: bytes,
) -> tuple[Publishable, bool]:
    """核验二进制产物并评估对应运行的可服务性。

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
    """执行二进制产物核验与发布试算。

    Args: source, meta, payload, executors。
    """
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
    """评估运行可服务性并校验及提升二进制产物。

    Args: store, source, version_id, executors。
    """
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
    """构造待落库的模型产物元信息记录。Args: version_id, meta。"""
    return ModelingModelArtifact(
        model_version_id=version_id,
        object_key=as_text(meta.get("object_key")),
        digest=as_text(meta.get("digest")),
        size_bytes=int(meta.get("size_bytes") or 0),
        format_version=int(meta.get("format_version") or 0),
        runtime_json=as_dict(meta.get("runtime")),
    )


async def update_version_metadata(
    session: AsyncSession,
    *,
    version_id: uuid.UUID,
    payload: ModelVersionUpdateIn,
    loaded: ModelVersion | None = None,
) -> ModelVersionOut:
    """修改版本名称、说明和文件夹。

    Args: session, version_id, payload, loaded。
    """
    row = (
        loaded
        if loaded is not None
        else await require_version(session, version_id)
    )
    if payload.name is not None:
        row.name = payload.name
    if "description" in payload.model_fields_set:
        row.description = payload.description
    if "folder_id" in payload.model_fields_set:
        if payload.folder_id is not None:
            await model_folder.require_folder(session, payload.folder_id)
        row.folder_id = payload.folder_id
    await session.flush()
    return await present_version(session, row)


async def present_version(
    session: AsyncSession, row: ModelVersion
) -> ModelVersionOut:
    """将已加载的模型版本记录组装为对外详情输出。

    Args: session, row。
    """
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


async def get_version(
    session: AsyncSession, version_id: uuid.UUID
) -> ModelVersionOut:
    """查询单个模型版本详情。Args: session, version_id。"""
    return await present_version(
        session, await require_version(session, version_id)
    )


async def retire_locked_pipeline_version(
    session: AsyncSession, row: ModelVersion
) -> None:
    """在已锁工作流事务内退役未被引用且允许移除的模型版本。

    Args: session, row。
    """
    await state_crud.lock_instance(session, row.pipeline_id)
    locked = await state_crud.lock_version(session, row.id, loaded=row)
    if locked is None:
        raise ModelVersionNotFound("模型版本不存在")
    if await state_crud.version_references(
        session, row.id
    ) or await state_crud.version_history_references(session, row.id):
        raise ModelVersionInUse("模型版本仍被部署、公式或切换历史引用")
    if await has_workflow_version_bindings(session, [row.id]):
        raise ModelVersionInUse("模型版本仍用于空调预测，请先解除绑定")
    await model_version_crud.delete(session, locked)
    try:
        await session.flush()
    except IntegrityError as error:
        if not _is_hvac_binding_fk_error(error):
            raise
        raise ModelVersionInUse(
            "模型版本仍用于空调预测，请先解除绑定"
        ) from error


async def retire_version(session: AsyncSession, version_id: uuid.UUID) -> None:
    """退役未被引用且允许移除的模型版本。Args: session, version_id。"""
    row = await require_version(session, version_id)
    await pipeline_crud.lock(session, row.pipeline_id)
    await retire_locked_pipeline_version(session, row)


def _is_hvac_binding_fk_error(error: IntegrityError) -> bool:
    """判断完整性错误是否由空调预测绑定外键约束触发。Args: error。"""
    classified = classify_db_error(error)
    if classified.constraint_name in _HVAC_BINDING_FKS:
        return True
    detail = str(error.orig)
    return any(name in detail for name in _HVAC_BINDING_FKS)


async def retire_version_command(
    session: AsyncSession,
    version_id: uuid.UUID,
    store: ObjectStore | None = None,
) -> CommandResourceOut:
    """退役指定模型版本并在提交后清理对应产物对象。

    Args: session, version_id, store。
    """
    await retire_version(session, version_id)
    artifact_cleanup.discard_after_commit(
        session, store, artifact_store.model_key(str(version_id))
    )
    return CommandResourceOut(id=version_id)


async def has_formula_binding(session: AsyncSession, fx_code: str) -> bool:
    """判断指定公式标识是否存在模型公式绑定引用。

    Args: session, fx_code。
    """
    return await binding_crud.get_by_code(session, fx_code) is not None


async def update_binding(
    session: AsyncSession,
    *,
    binding_id: uuid.UUID,
    payload: ModelBindingUpdateIn,
    actor: Actor,
) -> ModelBindingImpactOut:
    """更新绑定版本或启停状态并返回影响面。

    Args: session, binding_id, payload, actor。
    """
    version_id = payload.model_version_id
    is_enabled = payload.is_enabled
    is_remap_confirmed = payload.is_remap_confirmed
    row = await binding_service.require_binding(session, binding_id)
    if version_id is not None:
        row = await binding_service.rebind(
            session,
            binding=row,
            version_id=version_id,
            actor=actor,
            is_remap_confirmed=is_remap_confirmed,
            should_flush=is_enabled is None,
        )
    if is_enabled is not None:
        row = await binding_service.set_enabled(
            session, binding=row, is_enabled=is_enabled, actor=actor
        )
    library = await formula_library.load_library(session)
    usages = await formula_usage.find_usages(session, row.fx_code, library)
    return ModelBindingImpactOut(
        **to_binding_out(
            row, is_orphaned=row.fx_code not in library.entries
        ).model_dump(),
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
    """按节点读取发布所需的运行记录摘要。Args: session, run_id。"""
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
    """提取发布时冻结的模型评估指标。Args: graph, records。"""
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


def fingerprint(
    row_count: int | None, table_codes: list[str]
) -> dict[str, Any]:
    """生成模型版本的训练数据与运行环境指纹。Args: row_count, table_codes。"""
    return {
        "format_version": FINGERPRINT_FORMAT_VERSION,
        "python": sys.version.split()[0],
        "numpy": numpy.__version__,
        "sklearn": sklearn.__version__,
        "rows": row_count,
        "table_codes": sorted(table_codes),
    }


def _table_codes_of(run: Any) -> list[str]:
    """提取运行所依赖的来源台账编码列表。Args: run。"""
    return list(source_table_codes(graph_of_run(run)))


def to_version_summary(row: ModelVersion) -> ModelVersionSummaryOut:
    """将模型版本记录转换为摘要输出。Args: row。"""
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
    """将模型版本记录转换为详情输出。Args: row。"""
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
    """将数值型字段安全转换为浮点数。Args: value。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def to_binding_out(
    row: ModelingBinding, *, is_orphaned: bool
) -> ModelBindingOut:
    """将模型绑定记录转换为对外输出。Args: row, is_orphaned。"""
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

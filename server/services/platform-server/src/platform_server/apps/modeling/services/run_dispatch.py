"""原子认领并调度建模运行的逐节点执行与终态收敛。"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from lib.errors import AppError
from lib.logging import get_logger
from lib.objectstore import ObjectStore, ObjectStoreError
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.modeling.crud import node_run_crud, run_crud
from platform_server.apps.modeling.models import ModelingNodeRun, ModelingRun
from platform_server.apps.modeling.protocols import ACTIVE_RUN_STATUSES
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import (
    artifact_store,
    bdm_frame,
    frame_export,
    frame_source,
    hvac_frame,
    presenters,
    promotion_validation,
)
from platform_server.apps.modeling.services.bdm_client import BdmConnection
from platform_server.apps.modeling.services.run_executor import (
    Execution,
    NodeOutcome,
    NodeRunner,
    RunOutcome,
    Sources,
    execute_graph,
)
from platform_server.apps.modeling.services.sessions import Sessions

if TYPE_CHECKING:
    from platform_server.apps.modeling.services.run_pool import NodePool

_logger = get_logger("platform.modeling.dispatch")

RUN_DONE = "done"  # 运行执行完成去向
RUN_INTERRUPTED = "interrupted"  # 运行执行中断去向
RUN_ORPHANED = "orphaned"  # 无可认领运行去向
RUN_BUSY = "busy"  # 已有活跃执行去向

INTERRUPTED_REASON = "上一次执行中断了，请重新运行"  # 执行中断提示
ORCHESTRATION_REASON = "运行中途出错了，请重新运行"  # 编排异常提示


@dataclass(frozen=True)
class DispatchOptions:
    """单次运行调度的外部依赖与选项。"""

    runner: NodeRunner
    tz_offset_minutes: int
    store: ObjectStore | None = None
    bdm_connection: BdmConnection | None = None
    pool: NodePool | None = None
    stale_after_s: float = 3600
    business_timezone: str | None = None
    hvac_reader: AcSourceReader | None = None


@dataclass(frozen=True)
class DispatchReport:
    """单次运行调度的处理结果。"""

    outcome: str
    status: str = ""
    pipeline_id: uuid.UUID | None = None


async def execute_run(
    sessions: Sessions, *, run_id: uuid.UUID, options: DispatchOptions
) -> DispatchReport:
    """认领并执行指定建模运行。Args: sessions, run_id, options。"""
    claimed = await _claim(
        sessions, run_id, stale_after_s=options.stale_after_s
    )
    if isinstance(claimed, str):
        return DispatchReport(outcome=RUN_BUSY)
    if claimed is None:
        return DispatchReport(outcome=RUN_ORPHANED)
    if claimed.is_redelivery:
        await _finish(sessions, run_id, _interrupted())
        return DispatchReport(
            outcome=RUN_INTERRUPTED,
            status="failed",
            pipeline_id=claimed.pipeline_id,
        )
    outcome = await _run_claimed(sessions, run_id, claimed, options)
    status = await _finish(sessions, run_id, outcome)
    return DispatchReport(
        outcome=RUN_DONE,
        status=status,
        pipeline_id=claimed.pipeline_id,
    )


async def _run_claimed(
    sessions: Sessions,
    run_id: uuid.UUID,
    claimed: _Claimed,
    options: DispatchOptions,
) -> RunOutcome:
    """预取数据源并执行已认领的计算图。

    Args: sessions, run_id, claimed, options。
    """
    try:
        sources = (
            Sources(frames={})
            if claimed.is_cancel_requested
            else await _load_sources(sessions, claimed, options)
        )
        return await execute_graph(
            claimed.graph,
            execution=Execution(
                sources=sources,
                tz_offset_minutes=options.tz_offset_minutes,
                business_timezone=options.business_timezone,
                runner=options.runner,
                should_cancel=lambda: _is_cancelled(sessions, run_id),
                on_node_finished=lambda node: _persist(
                    sessions,
                    run_id,
                    node,
                    _Sinks(
                        store=options.store,
                        is_keeping_frames=claimed.is_keeping_frames,
                        pool=options.pool,
                    ),
                ),
            ),
        )
    except Exception as error:
        _logger.error(
            "modeling_run_orchestration_failed",
            "运行编排抛出异常",
            run_id=str(run_id),
            error=error,
        )
        return _orchestration_failed(error)


def _orchestration_failed(error: Exception) -> RunOutcome:
    """构造编排异常对应的运行失败结果。Args: error。"""
    is_readable = isinstance(error, (AppError, ObjectStoreError))
    return RunOutcome(
        status="failed",
        nodes=(),
        error_text=str(error) if is_readable else ORCHESTRATION_REASON,
    )


@dataclass(frozen=True)
class _Claimed:
    """已成功认领的运行执行上下文。"""

    graph: PipelineGraph
    is_redelivery: bool
    pipeline_id: uuid.UUID
    is_keeping_frames: bool
    is_cancel_requested: bool = False


async def _claim(
    sessions: Sessions,
    run_id: uuid.UUID,
    *,
    stale_after_s: float = 3600,
    now: datetime | None = None,
) -> _Claimed | str | None:
    """原子认领待执行运行并返回执行上下文。

    Args: sessions, run_id, stale_after_s, now。
    """
    async with sessions.session() as session:
        run = await run_crud.get_for_update(session, run_id)
        if run is None or run.status not in ACTIVE_RUN_STATUSES:
            return None
        moment = now or datetime.now(UTC)
        if _is_healthy_execution(run, moment, stale_after_s):
            return RUN_BUSY
        redelivery = run.attempt > 0
        run.attempt += 1
        if not redelivery:
            if not run.cancel_requested:
                run.status = "running"
            run.started_at = moment
            run.heartbeat_at = moment
        return _Claimed(
            graph=presenters.graph_of(run.graph_snapshot),
            is_redelivery=redelivery,
            pipeline_id=run.pipeline_id,
            is_keeping_frames=run.is_keeping_frames,
            is_cancel_requested=run.cancel_requested,
        )


def _is_healthy_execution(
    run: ModelingRun,
    now: datetime,
    stale_after_s: float,
) -> bool:
    """判断运行是否仍由未超时的活跃执行持有。Args: run, now, stale_after_s。"""
    heartbeat = run.heartbeat_at or run.started_at
    return (
        run.attempt > 0
        and run.status in {"running", "cancelling"}
        and heartbeat is not None
        and heartbeat >= now - timedelta(seconds=stale_after_s)
    )


async def _load_sources(
    sessions: Sessions,
    claimed: _Claimed,
    options: DispatchOptions,
) -> Sources:
    """预取计算图所需的各类输入数据源。Args: sessions, claimed, options。"""
    now = datetime.now(UTC)
    async with sessions.session() as session:
        prefetched = await frame_source.prefetch(
            session, graph=claimed.graph, now=now
        )
    external = await bdm_frame.prefetch(
        options.bdm_connection, claimed.graph, now=now, pool=options.pool
    )
    reader = options.hvac_reader
    hvac = await hvac_frame.prefetch(
        sessions,
        claimed.graph,
        now,
        reader=reader,
    )
    return Sources(
        frames=prefetched.frames | external.frames | hvac.frames,
        failures=prefetched.failures | external.failures | hvac.failures,
    )


async def _is_cancelled(sessions: Sessions, run_id: uuid.UUID) -> bool:
    """查询指定运行是否已收到取消请求。Args: sessions, run_id。"""
    try:
        async with sessions.session() as session:
            run = await run_crud.get(session, run_id)
            return bool(run is not None and run.cancel_requested)
    except Exception as error:
        _logger.warning(
            "modeling_cancel_unreadable", "取消标志读不出来", error=error
        )
        return False


@dataclass(frozen=True)
class _Sinks:
    """落库那一步要往哪儿写字节，以及要不要写全量帧。"""

    store: ObjectStore | None
    is_keeping_frames: bool
    pool: NodePool | None


async def _persist(
    sessions: Sessions,
    run_id: uuid.UUID,
    node: NodeOutcome,
    sinks: _Sinks,
) -> None:
    """保存单节点执行结果、产物与导出帧。

    Args: sessions, run_id, node, sinks。
    """
    artifact = (
        None
        if node.artifact is None
        else await _write_artifact(run_id, node, sinks.store)
    )
    frames = (
        await frame_export.write_all(
            sinks.store, str(run_id), node.node_id, node.frames, pool=sinks.pool
        )
        if sinks.is_keeping_frames
        else {}
    )
    async with sessions.session() as session:
        node_run_crud.add(
            session, _node_row(run_id, node, artifact, frames or None)
        )
        run = await run_crud.get(session, run_id)
        if run is not None:
            run_crud.touch(run)


async def _write_artifact(
    run_id: uuid.UUID, node: NodeOutcome, store: ObjectStore | None
) -> dict[str, Any] | None:
    """上传节点产出的模型二进制产物并返回元信息。Args: run_id, node, store。"""
    if node.artifact is None:  # pragma: no cover  # 调用点已判空
        return None
    if store is None:
        raise ObjectStoreError(
            "这条流水线产出了二进制模型，而本部署没有配对象存储"
        )
    key = artifact_store.run_key(str(run_id), node.node_id)
    await store.put_bytes(
        key,
        node.artifact.payload,
        content_type=artifact_store.CONTENT_TYPE,
    )
    _logger.info(
        "modeling_artifact_written",
        "模型产物已落对象存储",
        run_id=str(run_id),
        node_id=node.node_id,
        size_bytes=node.artifact.size_bytes,
    )
    return artifact_store.meta_of(node.artifact, key)


def _node_row(
    run_id: uuid.UUID,
    node: NodeOutcome,
    artifact: dict[str, Any] | None,
    frames: dict[str, dict[str, object]] | None,
) -> ModelingNodeRun:
    """将节点执行结果构建为持久化记录。Args: run_id, node, artifact, frames。"""
    return ModelingNodeRun(
        run_id=run_id,
        node_id=node.node_id,
        operator=node.operator,
        alias=node.alias or None,
        ordinal=node.ordinal,
        status=node.status,
        duration_ms=node.duration_ms,
        error_text=node.error_text or None,
        preview_json=node.preview or None,
        preview_truncated=node.is_preview_truncated,
        fitted_json=node.fitted,
        report_json=node.report,
        io_json=node.io or None,
        artifact_json=artifact,
        frames_json=frames,
    )


def _interrupted() -> RunOutcome:
    """构造执行中断对应的失败结果。"""
    return RunOutcome(status="failed", nodes=(), error_text=INTERRUPTED_REASON)


async def _finish(
    sessions: Sessions, run_id: uuid.UUID, outcome: RunOutcome
) -> str:
    """持久化运行终态并返回最终状态。Args: sessions, run_id, outcome。"""
    async with sessions.session() as session:
        run = await run_crud.get_for_update(session, run_id)
        if run is None:
            return outcome.status
        landed = (
            replace(outcome, status="cancelled")
            if outcome.status == "succeeded" and run.cancel_requested
            else outcome
        )
        _apply_terminal(run, landed)
        if landed.status == "succeeded":
            _capture_validation(run, landed)
        return landed.status


def _capture_validation(run: ModelingRun, outcome: RunOutcome) -> None:
    """记录成功运行的数据边界与共同验证样本。Args: run, outcome。"""
    raw = promotion_validation.source_frame(outcome)
    if raw is None:
        return
    run.source_latest_at = promotion_validation.source_latest_at(raw)
    if run.trigger == "schedule" and run.auto_publish:
        holdout = promotion_validation.make_holdout(
            presenters.graph_of(run.graph_snapshot), outcome, raw
        )
        if holdout is not None:
            run.promotion_validation = holdout.model_dump(mode="json")


def _apply_terminal(run: ModelingRun, outcome: RunOutcome) -> None:
    """将运行终态字段与耗时写入运行记录。Args: run, outcome。"""
    finished = datetime.now(UTC)
    run.status = outcome.status
    run.finished_at = finished
    run.row_count = outcome.row_count
    run.source_truncated = outcome.is_source_truncated
    run.error_text = outcome.error_text or None
    if outcome.status != "succeeded" and run.publication_status == "pending":
        run.publication_status = "skipped"
        run.publication_error = "训练未成功，已保留现有发布模型"
    if run.started_at is not None:
        run.duration_ms = int(
            (finished - run.started_at).total_seconds() * 1000
        )
    run_crud.touch(run)

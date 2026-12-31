"""提供建模运行的发起、查询与取消服务。"""

import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.errors import PermissionDenied
from lib.errors.base import FieldError
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.modeling.canvas_protocol import require_canvas
from platform_server.apps.modeling.crud import (
    deployment_crud,
    node_run_crud,
    pipeline_crud,
    run_crud,
)
from platform_server.apps.modeling.crud import management_queries as query_crud
from platform_server.apps.modeling.errors import (
    GraphInvalid,
    NodeRunNotFound,
    PipelineNotFound,
    RunAlreadyActive,
    RunNotCancellable,
    RunNotFound,
)
from platform_server.apps.modeling.models import ModelingRun
from platform_server.apps.modeling.operators.hvac_source import HVAC_SOURCES
from platform_server.apps.modeling.protocols import ACTIVE_RUN_STATUSES
from platform_server.apps.modeling.schemas import (
    NodeRunOut,
    PipelineGraph,
    RunOut,
    RunStartIn,
)
from platform_server.apps.modeling.services import presenters, run_queue
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.graph_revision import frozen_graph
from platform_server.apps.modeling.services.graph_walk import GraphAnalysis
from platform_server.apps.modeling.services.management_guard import (
    require_active_instance,
)
from platform_server.apps.modeling.services.pipeline_service import Actor


@dataclass(frozen=True)
class RunContext:
    """封装发起一次运行所需的外部上下文。"""

    actor: Actor
    stream: StreamLike
    target: StreamGroup
    now: datetime
    can_publish: bool = False
    can_read_hvac: bool = False


async def start_run(
    session: AsyncSession,
    *,
    pipeline_id: uuid.UUID,
    payload: RunStartIn,
    context: RunContext,
) -> RunOut:
    """校验工作流图、创建待执行运行记录并安排任务投递。

    Args: session, pipeline_id, payload, context。
    """
    if payload.should_auto_publish and not context.can_publish:
        raise PermissionDenied("训练并发布需要模型发布权限")
    pipeline = await pipeline_crud.lock(session, pipeline_id)
    if pipeline is None:
        raise PipelineNotFound("流水线不存在")
    if await run_crud.pending_publication_of(session, pipeline_id):
        raise RunAlreadyActive("上次训练仍在保存或发布模型，请等待完成")
    instance = await require_active_instance(session, pipeline_id)
    graph = presenters.editable_graph(pipeline.graph_json)
    require_canvas(graph.format_version)
    analysis = GraphAnalysis(graph)
    _require_valid(graph, analysis=analysis)
    _require_source_access(graph, can_read_hvac=context.can_read_hvac)
    if any(node.operator == "energy_rules" for node in graph.nodes):
        context = replace(
            context, target=run_queue.rules_target(context.target)
        )
    deployments = await deployment_crud.for_pipeline(session, pipeline_id)
    deployed = deployments[0] if len(deployments) == 1 else None
    frozen = frozen_graph(graph, analysis=analysis)
    run = await run_crud.add_active(
        session,
        ModelingRun(
            pipeline_id=pipeline.id,
            status="pending",
            graph_snapshot=frozen.model_dump(mode="json"),
            trigger=payload.trigger,
            is_keeping_frames=payload.is_keeping_frames,
            auto_publish=payload.should_auto_publish,
            publication_status="pending",
            publication_expected_revision=(
                (deployed.revision or 1) if deployed else 0
            ),
            publication_deployment_id=deployed.id if deployed else None,
            created_by=context.actor.user_id,
            created_by_name=context.actor.name,
        ),
    )
    _enqueue_after_commit(session, run, context)
    return presenters.to_run_out(run, [], graph=frozen).model_copy(
        update={
            "instance_id": instance.id if instance is not None else None,
            "published_version_id": None,
        }
    )


def _enqueue_after_commit(
    session: AsyncSession, run: ModelingRun, context: RunContext
) -> None:
    """登记事务提交后的运行任务投递动作。Args: session, run, context。"""
    message = run_queue.new_message(run.id)
    run.traceparent = message.traceparent
    run.dispatch_after = context.now + timedelta(seconds=60)

    async def publish() -> None:
        """向目标队列投递当前运行消息。"""
        await run_queue.publish_run(
            context.stream, target=context.target, message=message
        )

    after_commit(session, publish)


async def get_run(
    session: AsyncSession,
    run_id: uuid.UUID,
    *,
    graph: PipelineGraph | None = None,
) -> RunOut:
    """查询运行详情与各节点状态清单。Args: session, run_id, graph。"""
    run = await require_run(session, run_id)
    result = presenters.to_run_out(
        run,
        await node_run_crud.list_by_run(session, run.id),
        graph=graph,
    )
    instances = await query_crud.instance_ids(session, [run.pipeline_id])
    versions = await query_crud.published_versions(session, [run.id])
    return result.model_copy(
        update={
            "instance_id": (
                run.pipeline_id if run.pipeline_id in instances else None
            ),
            "published_version_id": versions.get(run.id),
        }
    )


async def require_run_graph_access(
    session: AsyncSession, run_id: uuid.UUID, *, can_read_hvac: bool
) -> tuple[ModelingRun, PipelineGraph]:
    """按运行记录中的工作流来源校验数据访问权限并返回图定义。

    Args: session, run_id, can_read_hvac。
    """
    run = await require_run(session, run_id)
    graph = presenters.graph_of(run.graph_snapshot)
    _require_source_access(graph, can_read_hvac=can_read_hvac)
    return run, graph


async def require_run_data_access(
    session: AsyncSession, run_id: uuid.UUID, *, can_read_hvac: bool
) -> ModelingRun:
    """按运行记录中的工作流来源校验数据访问权限。

    Args: session, run_id, can_read_hvac。
    """
    run, _ = await require_run_graph_access(
        session, run_id, can_read_hvac=can_read_hvac
    )
    return run


def _require_source_access(
    graph: PipelineGraph, *, can_read_hvac: bool
) -> None:
    """校验工作流中包含受控数据源时的访问权限。Args: graph, can_read_hvac。"""
    if not can_read_hvac and any(
        node.operator in HVAC_SOURCES for node in graph.nodes
    ):
        raise PermissionDenied("使用空调观测需要空调查看权限")


async def get_node_run(
    session: AsyncSession,
    *,
    run_id: uuid.UUID,
    node_id: str,
    can_read_hvac: bool = False,
) -> NodeRunOut:
    """查询单个节点运行详情及结果摘要。

    Args: session, run_id, node_id, can_read_hvac。
    """
    await require_run_data_access(session, run_id, can_read_hvac=can_read_hvac)
    row = await node_run_crud.get_node(session, run_id=run_id, node_id=node_id)
    if row is None:
        raise NodeRunNotFound("这次运行里没有这个节点的记录")
    return presenters.to_node_out(row)


async def cancel_run(session: AsyncSession, run_id: uuid.UUID) -> RunOut:
    """请求取消指定运行并标记为取消中状态。Args: session, run_id。"""
    run = await run_crud.get_for_update(session, run_id)
    if run is None:
        raise RunNotFound("运行记录不存在")
    if run.status not in ACTIVE_RUN_STATUSES:
        raise RunNotCancellable("这次运行已经结束了，取消不了")
    run.cancel_requested = True
    run.status = "cancelling"
    await session.flush()
    return await get_run(session, run_id)


async def require_run(session: AsyncSession, run_id: uuid.UUID) -> ModelingRun:
    """读取指定运行记录，不存在时抛出未找到错误。Args: session, run_id。"""
    row = await run_crud.get(session, run_id)
    if row is None:
        raise RunNotFound("运行记录不存在")
    return row


def _require_valid(
    graph: PipelineGraph,
    *,
    analysis: GraphAnalysis | None = None,
) -> None:
    """校验工作流图有效性，不合法时抛出详细校验错误。Args: graph, analysis。"""
    issues = check_graph(graph, analysis=analysis)
    if not issues:
        return
    raise GraphInvalid(
        "流水线还有问题，先改好再运行",
        details=tuple(
            FieldError(
                field=item.node_id or item.edge_id or "graph",
                code="graph_invalid",
                message=item.message,
            )
            for item in issues
        ),
    )

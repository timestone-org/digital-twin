"""发起、读取与取消一次运行。

⚠ 发起只做两件事：建运行行、**提交之后**把 run_id 投进队列，随即 202 返回一个
`pending` 的运行。真正的执行在 worker 角色里（`run_dispatch` / `run_worker`），
所以 API 副本重启不影响在跑的运行，训练的 CPU 也不与业务 API 抢核（D16）。
⚠ 投递必须走 `lib.db.after_commit` 而不是 FastAPI 的 BackgroundTasks——后者在
发响应时就地 await，排在会话提交**之前**，消费者会先于提交读到运行行还不存在。
"""

import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.errors import PermissionDenied
from lib.errors.base import FieldError
from lib.stream import StreamGroup, StreamLike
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
    RunAlreadyActive,
    RunNotCancellable,
    RunNotFound,
)
from platform_server.apps.modeling.models import ModelingRun
from platform_server.apps.modeling.operators import registry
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
from platform_server.apps.modeling.services.management_guard import (
    require_active_instance,
)
from platform_server.apps.modeling.services.pipeline_service import (
    Actor,
    require_pipeline,
)


@dataclass(frozen=True)
class RunContext:
    """发起一次运行要的外部条件。"""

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
    """校验图 → 建运行行 → 提交后投队列。返回的是一个 `pending` 的运行。

    ⚠ 图快照在建行那一刻冻结：之后流水线被改被删，这次运行依然复现得出当时的
    拓扑与参数（D6）。
    Args: session, pipeline_id, payload, context。
    """
    if payload.should_auto_publish and not context.can_publish:
        raise PermissionDenied("训练并发布需要模型发布权限")
    await pipeline_crud.lock(session, pipeline_id)
    if await run_crud.pending_publication_of(session, pipeline_id):
        raise RunAlreadyActive("上次训练仍在保存或发布模型，请等待完成")
    await require_active_instance(session, pipeline_id)
    pipeline = await require_pipeline(session, pipeline_id)
    graph = presenters.graph_of(pipeline.graph_json)
    _require_valid(graph)
    _require_source_access(graph, can_read_hvac=context.can_read_hvac)
    if any(node.operator == "energy_rules" for node in graph.nodes):
        context = replace(
            context, target=run_queue.rules_target(context.target)
        )
    deployments = await deployment_crud.for_pipeline(session, pipeline_id)
    deployed = deployments[0] if len(deployments) == 1 else None
    run = await run_crud.add_active(
        session,
        ModelingRun(
            pipeline_id=pipeline.id,
            status="pending",
            graph_snapshot=_snapshot_of(graph),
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
    return await get_run(session, run.id)


def _snapshot_of(graph: PipelineGraph) -> dict[str, object]:
    """冻结校验后的实际生效参数；Args: graph。"""
    nodes = [
        node.model_copy(
            update={
                "config": registry.get(node.operator)
                .CONFIG_MODEL.model_validate(node.config)
                .model_dump(mode="json")
            }
        )
        for node in graph.nodes
    ]
    return graph.model_copy(update={"nodes": nodes}).model_dump(mode="json")


def _enqueue_after_commit(
    session: AsyncSession, run: ModelingRun, context: RunContext
) -> None:
    """排一次提交后的投递。

    ⚠ 钩子失败只记日志、不回滚已落库的运行行：那一行的状态是 `pending`，
    在途集合里占着位，由 `schedule_worker` 按 `dispatch_after` 补偿重投。
    比起「响应 500 但运行行已经在库里」，这个方向更容易解释。
    Args: session, run_id, context。
    """
    message = run_queue.new_message(run.id)
    run.traceparent = message.traceparent
    run.dispatch_after = context.now + timedelta(seconds=60)

    async def publish() -> None:
        await run_queue.publish_run(
            context.stream, target=context.target, message=message
        )

    after_commit(session, publish)


async def get_run(session: AsyncSession, run_id: uuid.UUID) -> RunOut:
    """运行详情 + 节点状态清单。前端每秒轮询的就是它，**不带结果摘要**。

    Args: session, run_id。
    """
    run = await require_run(session, run_id)
    result = presenters.to_run_out(
        run, await node_run_crud.list_by_run(session, run.id)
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


async def require_run_data_access(
    session: AsyncSession, run_id: uuid.UUID, *, can_read_hvac: bool
) -> None:
    """按冻结工作流校验结果取数权限。Args: session, run_id, can_read_hvac。"""
    run = await require_run(session, run_id)
    graph = presenters.graph_of(run.graph_snapshot)
    _require_source_access(graph, can_read_hvac=can_read_hvac)


def _require_source_access(
    graph: PipelineGraph, *, can_read_hvac: bool
) -> None:
    """空调观测数据需要空调查看权限。Args: graph, can_read_hvac。"""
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
    """单个节点的详情，含结果摘要。按节点懒加载。

    ⚠ 取不到就 404 + 明说，**绝不静默返回空**：中间结果丢了却显示「没有详情」
    的话，排查无从下手（§6.4）。
    Args: session, run_id, node_id。
    """
    await require_run_data_access(session, run_id, can_read_hvac=can_read_hvac)
    row = await node_run_crud.get_node(session, run_id=run_id, node_id=node_id)
    if row is None:
        raise NodeRunNotFound("这次运行里没有这个节点的记录")
    return presenters.to_node_out(row)


async def cancel_run(session: AsyncSession, run_id: uuid.UUID) -> RunOut:
    """请求取消。置旗标并转 `cancelling`，终态在下一个节点边界落。

    ⚠ 不直接写终态：那会出现一段「界面说已取消、子进程其实还在跑」的窗口
    （§6.2）。
    Args: session, run_id。
    """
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
    """取运行记录，取不到即 404。

    Args: session, run_id。
    """
    row = await run_crud.get(session, run_id)
    if row is None:
        raise RunNotFound("运行记录不存在")
    return row


def _require_valid(graph: PipelineGraph) -> None:
    """图不合法就带着逐条问题 400。

    Args: graph。
    """
    issues = check_graph(graph)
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

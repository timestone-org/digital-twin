"""提供工作流定义的增删改查与计算图校验服务。"""

import uuid
from dataclasses import dataclass
from enum import Enum
from typing import Literal

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import current_traceparent, parse_traceparent
from lib.web import Page
from platform_server.apps.modeling.canvas_protocol import require_canvas
from platform_server.apps.modeling.crud import (
    artifact_cleanup,
    management_state,
    model_version_crud,
    pipeline_crud,
    run_crud,
)
from platform_server.apps.modeling.crud.template import (
    add_audit,
    instances,
    templates,
)
from platform_server.apps.modeling.errors import (
    PipelineCodeTaken,
    PipelineHasVersions,
    PipelineNotFound,
    RunAlreadyActive,
    TemplateUnavailable,
)
from platform_server.apps.modeling.models import ModelingPipeline
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
    ModelingInstance,
)
from platform_server.apps.modeling.schemas import (
    GraphCheckOut,
    GraphIssueOut,
    PipelineCreateIn,
    PipelineGraph,
    PipelineOut,
    PipelineSummaryOut,
    PipelineUpdateIn,
)
from platform_server.apps.modeling.schemas.pipeline import PipelineListQuery
from platform_server.apps.modeling.services import artifact_store, presenters
from platform_server.apps.modeling.services.constraints import violates
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.graph_revision import (
    computation_key,
    frozen_graph,
    require_current,
)
from platform_server.apps.modeling.services.graph_walk import (
    GraphAnalysis,
    known_columns_by_node,
    source_table_codes,
)
from platform_server.apps.modeling.services.legacy_hvac_graph import (
    explicit_event_filters,
)
from platform_server.apps.modeling.services.observation_outputs import (
    observation_outputs,
)
from platform_server.apps.modeling.services.observations import (
    graph_observation_kinds,
    observation_issues,
    require_observations,
)
from platform_server.apps.modeling.services.pipeline_folder import (
    require_locked_folder,
)

PIPELINE_CODE_CONSTRAINT = "uq_modeling_pipelines_code"  # 流水线编码唯一约束名


class _Unset(Enum):
    """区分未传入可选参数与显式空值的内部哨兵类型。"""

    UNSET = "unset"


_UNSET: Literal[_Unset.UNSET] = _Unset.UNSET  # 未传入已锁定实例的默认哨兵


@dataclass(frozen=True)
class Actor:
    """表示执行工作流变更的操作者身份。"""

    user_id: str
    name: str
    source_ip: str | None = None


async def list_pipelines(
    session: AsyncSession, query: PipelineListQuery
) -> Page[PipelineSummaryOut]:
    """分页列出工作流。Args: session, query。"""
    rows, total = await pipeline_crud.page(session, query)
    return Page[PipelineSummaryOut](
        items=[presenters.to_pipeline_summary(row) for row in rows],
        page=query.page,
        size=query.size,
        total=total,
    )


async def get_pipeline(
    session: AsyncSession, pipeline_id: uuid.UUID
) -> PipelineOut:
    """获取工作流详情。

    Args: session, pipeline_id。
    """
    return presenters.to_pipeline_out(
        await require_pipeline(session, pipeline_id)
    )


async def create_pipeline(
    session: AsyncSession, *, payload: PipelineCreateIn, actor: Actor
) -> PipelineOut:
    """创建一条工作流定义。

    Args: session, payload, actor。
    """
    graph = explicit_event_filters(payload.graph)
    require_observations(graph)
    if await pipeline_crud.get_by_code(session, payload.code) is not None:
        raise PipelineCodeTaken("这个流水线编码已经被占用了")
    if payload.folder_id is not None:
        await require_locked_folder(session, payload.folder_id)
    row = pipeline_crud.add(
        session,
        ModelingPipeline(
            code=payload.code,
            name=payload.name,
            description=payload.description,
            folder_id=payload.folder_id,
            graph_json=graph.model_dump(),
            source_table_codes=list(source_table_codes(graph)),
            created_by=actor.user_id,
            created_by_name=actor.name,
        ),
    )
    try:
        await session.flush()
    except IntegrityError as error:
        if not violates(error, PIPELINE_CODE_CONSTRAINT):
            raise
        raise PipelineCodeTaken("这个流水线编码已经被占用了") from error
    return presenters.to_pipeline_out(row, graph=graph)


async def update_pipeline(
    session: AsyncSession,
    *,
    pipeline_id: uuid.UUID,
    payload: PipelineUpdateIn,
) -> PipelineOut:
    """更新工作流基本信息或计算图。

    Args: session, pipeline_id, payload。
    """
    row = await pipeline_crud.lock(session, pipeline_id)
    if row is None:
        raise PipelineNotFound("流水线不存在")
    if await instances.get(session, pipeline_id):
        raise TemplateUnavailable(
            "模型实例请通过集中配置入口修改，模板结构保持固定"
        )
    if payload.name is not None:
        row.name = payload.name
    if "description" in payload.model_fields_set:
        row.description = payload.description
    graph: PipelineGraph | None = None
    if payload.graph is not None:
        require_current(
            row.graph_json, payload.graph, payload.expected_graph_revision
        )
        graph = explicit_event_filters(payload.graph)
        require_observations(graph)
        row.graph_json = graph.model_dump()
        row.source_table_codes = list(source_table_codes(graph))
    await session.flush()
    return presenters.to_pipeline_out(row, graph=graph)


async def delete_pipeline(
    session: AsyncSession, pipeline_id: uuid.UUID, actor: Actor
) -> None:
    """删除可安全清理的工作流并保留模板快照。

    Args: session, pipeline_id, actor。
    """
    row = await pipeline_crud.lock(session, pipeline_id)
    if row is None:
        raise PipelineNotFound("流水线不存在")
    if await run_crud.active_of(
        session, pipeline_id
    ) or await run_crud.pending_publication_of(session, pipeline_id):
        raise RunAlreadyActive(
            "工作流仍有训练或模型发布正在进行，请等待完成后删除"
        )
    if await model_version_crud.count_of_pipeline(session, row.id):
        raise PipelineHasVersions("这条流水线下还有模型版本，请先把它们退役")
    run_ids = await run_crud.ids_of_pipeline(session, row.id)
    await remove_pipeline(session, row, actor)
    await artifact_cleanup.enqueue(
        session,
        [artifact_store.run_prefix(str(identity)) for identity in run_ids],
    )


async def remove_pipeline(
    session: AsyncSession,
    row: ModelingPipeline,
    actor: Actor,
    *,
    locked_instance: ModelingInstance | Literal[_Unset.UNSET] | None = _UNSET,
) -> None:
    """删除已核准清理的工作流并解除模板溯源。

    Args: session, row, actor, locked_instance。
    """
    pipeline_id = row.id
    instance = (
        await management_state.lock_instance(session, pipeline_id)
        if locked_instance is _UNSET
        else locked_instance
    )
    instance_template_id = str(instance.template_id) if instance else None
    if instance is not None:
        await instances.delete(session, instance)
        await session.flush()
    template_ids = await templates.detach_pipeline(session, pipeline_id)
    add_audit(
        session,
        ModelingConfigurationAudit(
            actor_id=actor.user_id,
            source_ip=actor.source_ip,
            action="workflow_deleted",
            target_id=pipeline_id,
            trace_id=parse_traceparent(current_traceparent()) or "",
            before_json={
                "code": row.code,
                "template_ids": [str(identity) for identity in template_ids],
                "instance_template_id": instance_template_id,
            },
            after_json=None,
        ),
    )
    await pipeline_crud.delete(session, row)


async def check_pipeline(
    session: AsyncSession,
    pipeline_id: uuid.UUID,
    *,
    graph: PipelineGraph | None = None,
) -> GraphCheckOut:
    """校验指定工作流的计算图或传入草稿图。

    Args: session, pipeline_id, graph。
    """
    row = await require_pipeline(session, pipeline_id)
    if graph is not None:
        return check_result(graph)
    return check_result(presenters.editable_graph(row.graph_json))


def check_result(graph: PipelineGraph) -> GraphCheckOut:
    """校验计算图并返回问题列表及各节点可见列。

    Args: graph。
    """
    require_canvas(graph.format_version)
    analysis = GraphAnalysis(graph)
    issues = check_graph(graph, analysis=analysis)
    outputs = observation_outputs(graph, analysis=analysis)
    kinds = graph_observation_kinds(graph, outputs)
    attachments = observation_issues(graph, kinds, outputs)
    return GraphCheckOut(
        computation_key=(
            computation_key(frozen_graph(graph, analysis=analysis))
            if not issues
            else ""
        ),
        observation_outputs=outputs,
        observation_kinds=kinds,
        observation_issues=attachments,
        is_valid=not (issues or attachments),
        issues=[
            GraphIssueOut(
                message=item.message,
                node_id=item.node_id,
                edge_id=item.edge_id,
            )
            for item in issues
        ],
        known_columns=known_columns_by_node(
            graph, analysis.nodes, analysis=analysis
        ),
    )


async def require_pipeline(
    session: AsyncSession, pipeline_id: uuid.UUID
) -> ModelingPipeline:
    """获取指定工作流定义，不存在时报错。

    Args: session, pipeline_id。
    """
    row = await pipeline_crud.get(session, pipeline_id)
    if row is None:
        raise PipelineNotFound("流水线不存在")
    return row

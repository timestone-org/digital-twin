"""提供模型实例的创建、查询、配置更新与视图转换能力。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud import (
    management_state,
    pipeline_crud,
    run_crud,
)
from platform_server.apps.modeling.crud.template import (
    InstanceRecord,
    instances,
    templates,
)
from platform_server.apps.modeling.errors import (
    GraphInvalid,
    InstanceNotFound,
    InstanceRevisionConflict,
    PipelineCodeTaken,
    RunNotFound,
    TemplateNotFound,
    TemplateUnavailable,
)
from platform_server.apps.modeling.management_errors import ModelingArchived
from platform_server.apps.modeling.models import ModelingPipeline
from platform_server.apps.modeling.models.template import ModelingInstance
from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.template import (
    ModelingConfigurationOut,
    ModelingInstanceConfigureIn,
    ModelingInstanceCreateIn,
    ModelingInstanceOut,
)
from platform_server.apps.modeling.services.configuration import (
    configure_graph_with_task,
    describe_configuration,
    model_task_of,
    require_template_graph,
)
from platform_server.apps.modeling.services.constraints import violates
from platform_server.apps.modeling.services.graph_walk import source_table_codes
from platform_server.apps.modeling.services.pipeline_service import (
    PIPELINE_CODE_CONSTRAINT,
    Actor,
)
from platform_server.apps.modeling.services.presenters import to_run_summary
from platform_server.apps.modeling.services.template_service import record_audit


async def create_instance(
    session: AsyncSession, payload: ModelingInstanceCreateIn, actor: Actor
) -> ModelingInstanceOut:
    """基于指定建模模板创建模型实例。Args: session, payload, actor。"""
    template = await templates.lock(session, payload.template_id)
    if template is None:
        raise TemplateNotFound("建模模板不存在")
    if not template.is_enabled:
        raise TemplateUnavailable("模板已停用，请选择可用模板")
    graph = PipelineGraph.model_validate(template.graph_json)
    task: ModelTask | None = None
    if payload.configuration is not None:
        graph, task = configure_graph_with_task(graph, payload.configuration)
    else:
        graph = require_template_graph(graph)
    pipeline = pipeline_crud.add(
        session,
        ModelingPipeline(
            code=payload.code,
            name=payload.name,
            description=payload.description,
            graph_json=graph.model_dump(mode="json"),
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
        raise PipelineCodeTaken("模型编码已经被占用") from error
    instance = instances.add(
        session,
        ModelingInstance(id=pipeline.id, template_id=template.id, revision=1),
    )
    record_audit(
        session,
        actor,
        "instance_created",
        pipeline.id,
        (None, pipeline.graph_json),
    )
    await session.flush()
    return to_instance(
        InstanceRecord(instance, pipeline, template, None, None),
        graph=graph,
        task=task,
    )


async def require_instance(
    session: AsyncSession, instance_id: uuid.UUID
) -> InstanceRecord:
    """读取指定模型实例记录，不存在时抛出异常。Args: session, instance_id。"""
    record = await instances.record(session, instance_id)
    if record is None:
        raise InstanceNotFound("模型实例不存在")
    return record


async def lock_instance(
    session: AsyncSession, instance_id: uuid.UUID
) -> InstanceRecord:
    """锁定并返回指定模型实例记录。Args: session, instance_id。"""
    await pipeline_crud.lock(session, instance_id)
    if await management_state.lock_instance(session, instance_id) is None:
        raise InstanceNotFound("模型实例不存在")
    return await require_instance(session, instance_id)


async def get_instance(
    session: AsyncSession, instance_id: uuid.UUID
) -> ModelingInstanceOut:
    """获取模型实例的对外视图。Args: session, instance_id。"""
    return to_instance(await require_instance(session, instance_id))


async def get_configuration(
    session: AsyncSession,
    instance_id: uuid.UUID,
    run_id: uuid.UUID | None = None,
) -> ModelingConfigurationOut:
    """获取模型实例当前或指定历史运行的配置视图。

    Args: session, instance_id, run_id。
    """
    record = await require_instance(session, instance_id)
    current = PipelineGraph.model_validate(record.pipeline.graph_json)
    graph = (
        await _historical_graph(session, record, run_id, current=current)
        if run_id is not None
        else current
    )
    result = describe_configuration(graph)
    return result.model_copy(
        update={"instance": to_instance(record, graph=current)}
    )


async def _historical_graph(
    session: AsyncSession,
    record: InstanceRecord,
    run_id: uuid.UUID,
    *,
    current: PipelineGraph,
) -> PipelineGraph:
    """读取并校验与当前实例结构一致的历史运行图。

    Args: session, record, run_id, current。
    """
    run = await run_crud.get(session, run_id)
    if run is None or run.pipeline_id != record.instance.id:
        raise RunNotFound("本模型实例下没有这次训练记录")
    snapshot = PipelineGraph.model_validate(run.graph_snapshot)
    if _structure_of(snapshot) != _structure_of(current):
        raise GraphInvalid(
            "历史运行的流水线结构与当前模型不一致，不能用于优化配置"
        )
    require_template_graph(snapshot)
    return snapshot


def _structure_of(graph: PipelineGraph) -> dict[str, object]:
    """提取用于一致性比对的图结构摘要。Args: graph。"""
    return {
        "format_version": graph.format_version,
        "nodes": sorted((node.id, node.operator) for node in graph.nodes),
        "edges": sorted(edge.model_dump_json() for edge in graph.edges),
    }


async def configure_instance(
    session: AsyncSession,
    instance_id: uuid.UUID,
    payload: ModelingInstanceConfigureIn,
    actor: Actor,
) -> ModelingInstanceOut:
    """校验修订与运行状态后更新模型实例配置。

    Args: session, instance_id, payload, actor。
    """
    record = await lock_instance(session, instance_id)
    if record.instance.archived_at is not None:
        raise ModelingArchived("模型实例已归档，请先恢复")
    if record.instance.revision != payload.expected_revision:
        raise InstanceRevisionConflict("模型配置已经更新，请重新加载后再保存")
    if await run_crud.active_of(session, instance_id):
        raise InstanceRevisionConflict(
            "模型正在训练，请等待结束或取消后再修改配置"
        )
    graph, task = configure_graph_with_task(
        PipelineGraph.model_validate(record.pipeline.graph_json),
        payload.configuration,
    )
    before = _configuration_snapshot(record)
    record.pipeline.graph_json = graph.model_dump(mode="json")
    record.pipeline.source_table_codes = list(source_table_codes(graph))
    if payload.name is not None:
        record.pipeline.name = payload.name
    if "description" in payload.model_fields_set:
        record.pipeline.description = payload.description
    record.instance.revision += 1
    record_audit(
        session,
        actor,
        "instance_configured",
        instance_id,
        (before, _configuration_snapshot(record)),
    )
    await session.flush()
    return to_instance(record, graph=graph, task=task)


def to_instance(
    record: InstanceRecord,
    *,
    graph: PipelineGraph | None = None,
    task: ModelTask | None = None,
) -> ModelingInstanceOut:
    """将模型实例持久化记录转换为对外响应对象。Args: record, graph, task。"""
    row = record.pipeline
    template = record.template
    resolved_task = (
        task
        if task is not None
        else model_task_of(
            graph
            if graph is not None
            else PipelineGraph.model_validate(row.graph_json)
        )
    )
    return ModelingInstanceOut(
        id=row.id,
        code=row.code,
        name=row.name,
        description=row.description,
        template_id=template.id,
        template_name=template.name,
        template_version=template.version,
        task=resolved_task,
        revision=record.instance.revision,
        archived_at=record.instance.archived_at,
        latest_run=(
            to_run_summary(record.latest_run).model_copy(
                update={
                    "instance_id": record.instance.id,
                    "published_version_id": record.latest_model_version_id,
                }
            )
            if record.latest_run
            else None
        ),
        created_at=record.instance.created_at,
        updated_at=record.instance.updated_at,
    )


def _configuration_snapshot(record: InstanceRecord) -> dict[str, object]:
    """生成用于审计记录的模型实例配置快照。Args: record。"""
    return {
        "graph": record.pipeline.graph_json,
        "name": record.pipeline.name,
        "description": record.pipeline.description,
    }

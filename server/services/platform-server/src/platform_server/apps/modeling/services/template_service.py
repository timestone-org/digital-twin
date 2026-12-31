"""提供建模模板的发布、查询、启停、删除与配置审计服务。"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import current_traceparent, parse_traceparent
from lib.web import Page, PageParams
from platform_server.apps.modeling.crud import pipeline_crud
from platform_server.apps.modeling.crud.template import (
    add_audit,
    instances,
    templates,
)
from platform_server.apps.modeling.errors import (
    PipelineNotFound,
    TemplateInUse,
    TemplateNotFound,
    TemplateUnavailable,
)
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
    ModelingTemplate,
)
from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.pipeline import (
    PipelineCreateIn,
    PipelineOut,
)
from platform_server.apps.modeling.schemas.template import (
    ModelingConfigurationOut,
    ModelingTemplateCreateIn,
    ModelingTemplateOut,
    ModelingTemplateUpdateIn,
    ModelingWorkflowCreateIn,
)
from platform_server.apps.modeling.services.configuration import (
    describe_configuration,
    model_task_of,
    validate_template_graph,
)
from platform_server.apps.modeling.services.pipeline_service import (
    Actor,
    create_pipeline,
)


async def create_template(
    session: AsyncSession, payload: ModelingTemplateCreateIn, actor: Actor
) -> ModelingTemplateOut:
    """基于工作流设计发布新的建模模板并记录审计。

    Args: session, payload, actor。
    """
    pipeline = await pipeline_crud.lock(session, payload.pipeline_id)
    if pipeline is None:
        raise PipelineNotFound("模板设计不存在")
    graph, task = validate_template_graph(
        PipelineGraph.model_validate(pipeline.graph_json)
    )
    row = templates.add(
        session,
        ModelingTemplate(
            pipeline_id=pipeline.id,
            code=pipeline.code,
            name=payload.name,
            description=payload.description,
            version=await templates.next_version(session, pipeline.id),
            graph_json=graph.model_dump(mode="json"),
            created_by=actor.user_id,
            created_by_name=actor.name,
        ),
    )
    await session.flush()
    record_audit(
        session, actor, "template_published", row.id, (None, row.graph_json)
    )
    return to_template(row, graph=graph, task=task)


async def list_templates(
    session: AsyncSession, keyword: str | None, page: PageParams
) -> Page[ModelingTemplateOut]:
    """按关键字分页查询建模模板列表。Args: session, keyword, page。"""
    rows, total = await templates.page(
        session, keyword=keyword, offset=page.offset, limit=page.size
    )
    return Page[ModelingTemplateOut](
        items=[to_template(row) for row in rows],
        page=page.page,
        size=page.size,
        total=total,
    )


async def require_template(
    session: AsyncSession, template_id: uuid.UUID
) -> ModelingTemplate:
    """获取指定建模模板记录，不存在时抛出未找到错误。

    Args: session, template_id。
    """
    row = await templates.get(session, template_id)
    if row is None:
        raise TemplateNotFound("建模模板不存在")
    return row


async def get_template(
    session: AsyncSession, template_id: uuid.UUID
) -> ModelingTemplateOut:
    """查询指定建模模板详情。Args: session, template_id。"""
    return to_template(await require_template(session, template_id))


async def create_workflow(
    session: AsyncSession,
    template_id: uuid.UUID,
    payload: ModelingWorkflowCreateIn,
    actor: Actor,
) -> PipelineOut:
    """依据启用中的模板创建新工作流并记录审计。

    Args: session, template_id, payload, actor。
    """
    template = await require_template(session, template_id)
    if not template.is_enabled:
        raise TemplateUnavailable("模板已停用，请选择启用的模板")
    result = await create_pipeline(
        session,
        payload=PipelineCreateIn(
            code=payload.code,
            name=payload.name,
            description=payload.description,
            folder_id=payload.folder_id,
            graph=PipelineGraph.model_validate(template.graph_json),
        ),
        actor=actor,
    )
    record_audit(
        session,
        actor,
        "workflow_created_from_template",
        result.id,
        (
            None,
            {
                "template_id": str(template.id),
                "template_version": template.version,
            },
        ),
    )
    return result


async def get_configuration(
    session: AsyncSession, template_id: uuid.UUID
) -> ModelingConfigurationOut:
    """返回指定模板的可配置参数描述。Args: session, template_id。"""
    row = await require_template(session, template_id)
    return describe_configuration(PipelineGraph.model_validate(row.graph_json))


async def update_template(
    session: AsyncSession,
    template_id: uuid.UUID,
    payload: ModelingTemplateUpdateIn,
    actor: Actor,
) -> ModelingTemplateOut:
    """更新建模模板启用状态并记录审计。

    Args: session, template_id, payload, actor。
    """
    row = await templates.lock(session, template_id)
    if row is None:
        raise TemplateNotFound("建模模板不存在")
    before: dict[str, object] = {"is_enabled": row.is_enabled}
    row.is_enabled = payload.is_enabled
    record_audit(
        session,
        actor,
        "template_availability_changed",
        row.id,
        (before, {"is_enabled": row.is_enabled}),
    )
    await session.flush()
    return to_template(row)


async def delete_template(
    session: AsyncSession, template_id: uuid.UUID, actor: Actor
) -> None:
    """删除未被实例引用的建模模板并记录审计。

    Args: session, template_id, actor。
    """
    row = await templates.lock(session, template_id)
    if row is None:
        return
    if await instances.has_template_reference(session, template_id):
        raise TemplateInUse("该模板仍被历史模型实例引用，无法删除")
    record_audit(
        session,
        actor,
        "template_deleted",
        template_id,
        ({"code": row.code, "name": row.name, "version": row.version}, None),
    )
    await templates.delete(session, row)


def to_template(
    row: ModelingTemplate,
    *,
    graph: PipelineGraph | None = None,
    task: ModelTask | None = None,
) -> ModelingTemplateOut:
    """将模板记录转换为对外输出模型。Args: row, graph, task。"""
    resolved = (
        graph
        if graph is not None
        else PipelineGraph.model_validate(row.graph_json)
    )
    return ModelingTemplateOut(
        id=row.id,
        pipeline_id=row.pipeline_id,
        code=row.code,
        name=row.name,
        description=row.description,
        version=row.version,
        task=model_task_of(resolved) if task is None else task,
        node_count=len(resolved.nodes),
        is_enabled=row.is_enabled,
        created_by_name=row.created_by_name,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def record_audit(
    session: AsyncSession,
    actor: Actor,
    action: str,
    target: uuid.UUID,
    changes: tuple[dict[str, object] | None, dict[str, object] | None],
) -> None:
    """写入一条建模配置变更审计记录。

    Args: session, actor, action, target, changes。
    """
    add_audit(
        session,
        ModelingConfigurationAudit(
            actor_id=actor.user_id,
            source_ip=actor.source_ip,
            action=action,
            target_id=target,
            trace_id=parse_traceparent(current_traceparent()) or "",
            before_json=changes[0],
            after_json=changes[1],
        ),
    )

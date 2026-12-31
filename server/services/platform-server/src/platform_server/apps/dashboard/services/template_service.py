"""提供大屏模板的查询、创建、删除与实例化功能。"""

import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.dashboard.crud.template import template_crud
from platform_server.apps.dashboard.crud.thumbnail import thumbnail_crud
from platform_server.apps.dashboard.errors import TemplateNotFound
from platform_server.apps.dashboard.models import DashboardTemplate
from platform_server.apps.dashboard.schemas.template import (
    TemplateCreateIn,
    TemplateInstantiateIn,
    TemplateOut,
    TemplateSummaryOut,
)
from platform_server.apps.dashboard.schemas.transfer import (
    DashboardExportOut,
    DashboardImportIn,
    DashboardImportOut,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)
from platform_server.apps.dashboard.services.transfer_service import (
    export_loaded_dashboard,
    import_dashboard,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
)

_logger = get_logger("platform.dashboard.template")


async def list_templates(
    session: AsyncSession, *, category: str | None, page: PageParams
) -> Page[TemplateSummaryOut]:
    """分页查询模板摘要列表。

    Args: session, category, page。
    """
    rows, total = await template_crud.list_page(
        session,
        statement=template_crud.build_query(category=category),
        offset=page.offset,
        limit=page.size,
    )
    return Page[TemplateSummaryOut](
        items=[to_summary_out(row) for row in rows],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_template(
    session: AsyncSession, *, template_id: uuid.UUID
) -> TemplateOut:
    """查询单个模板详情及整屏包内容。

    Args: session, template_id。
    """
    return to_template_out(await require_template(session, template_id))


async def create_template(
    session: AsyncSession, *, payload: TemplateCreateIn
) -> TemplateOut:
    """将指定大屏另存为独立模板。

    Args: session, payload。
    """
    source = await require_dashboard(session, payload.source_dashboard_id)
    document = await export_loaded_dashboard(session, dashboard=source)
    stored = await thumbnail_crud.get(session, source.id)
    template = DashboardTemplate(
        name=payload.name,
        description=payload.description,
        category=payload.category,
        thumbnail=None if stored is None else stored.data,
        payload_json=package_json(document),
        source_project_id=source.project_id,
    )
    template_crud.add(session, template)
    await session.flush()
    _logger.info(
        "dashboard_template_created",
        "模板已创建",
        template_id=str(template.id),
        source_dashboard_id=str(source.id),
    )
    return to_template_out(template, payload=document)


async def delete_template(
    session: AsyncSession, *, template_id: uuid.UUID
) -> None:
    """删除指定模板。

    Args: session, template_id。
    """
    template = await require_template(session, template_id)
    _logger.info(
        "dashboard_template_deleted", "模板已删除", template_id=str(template.id)
    )
    await template_crud.delete(session, template)


async def instantiate_template(
    session: AsyncSession,
    *,
    template_id: uuid.UUID,
    payload: TemplateInstantiateIn,
    context: ValidationContext,
) -> DashboardImportOut:
    """根据模板在目标项目下创建新大屏。

    Args: session, template_id, payload, context。
    """
    template = await require_template(session, template_id)
    created = await import_dashboard(
        session,
        DashboardImportIn(
            project_id=payload.target_project_id,
            payload=package_of(template),
            new_name=payload.name or template.name,
            interaction_node_map=payload.interaction_node_map,
        ),
        context=context,
    )
    _logger.info(
        "dashboard_template_instantiated",
        "模板已实例化",
        template_id=str(template.id),
        dashboard_id=str(created.id),
        unresolved_count=len(created.unresolved_bindings),
    )
    return created


async def require_template(
    session: AsyncSession, template_id: uuid.UUID
) -> DashboardTemplate:
    """获取指定模板，不存在时抛出未找到异常。

    Args: session, template_id。
    """
    template = await template_crud.get(session, template_id)
    if template is None:
        raise TemplateNotFound("模板不存在")
    return template


def package_json(document: DashboardExportOut) -> dict[str, Any]:
    """将导出文档序列化为模板整屏包字典。

    Args: document。
    """
    return document.model_dump(mode="json", by_alias=True)


def package_of(template: DashboardTemplate) -> DashboardExportOut:
    """将模板中保存的整屏包解析为导出文档对象。

    Args: template。
    """
    return DashboardExportOut.model_validate(template.payload_json)


def to_summary_out(template: DashboardTemplate) -> TemplateSummaryOut:
    """将模板实体转换为摘要响应对象。

    Args: template。
    """
    return TemplateSummaryOut.model_validate(template)


def to_template_out(
    template: DashboardTemplate,
    *,
    payload: DashboardExportOut | None = None,
) -> TemplateOut:
    """将模板实体转换为详情响应对象。

    Args: template, payload。
    """
    return TemplateOut(
        id=template.id,
        name=template.name,
        description=template.description,
        category=template.category,
        thumbnail=template.thumbnail,
        source_project_id=template.source_project_id,
        created_at=template.created_at,
        updated_at=template.updated_at,
        payload=package_of(template) if payload is None else payload,
    )

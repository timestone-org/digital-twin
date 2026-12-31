"""提供报告模板的查询、校验、保存、删除与审计服务。"""

import uuid

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import current_traceparent, parse_traceparent
from lib.web import Page, PageParams
from platform_server.apps.report.crud import templates
from platform_server.apps.report.errors import (
    ReportConflict,
    ReportInvalid,
    ReportNotFound,
)
from platform_server.apps.report.models import ReportAudit, ReportTemplate
from platform_server.apps.report.schemas.preview import ValidationOut
from platform_server.apps.report.schemas.template import (
    ReportTemplateCreateIn,
    ReportTemplateOut,
    ReportTemplateSummaryOut,
    TemplateBody,
    TemplateUpdateIn,
)
from platform_server.apps.report.services.document import validate_template


def to_summary(row: ReportTemplate) -> ReportTemplateSummaryOut:
    """将模板记录转换为摘要输出结构。Args: row。"""
    return ReportTemplateSummaryOut.model_validate(row)


def _output_with_body(
    row: ReportTemplate, body: TemplateBody
) -> ReportTemplateOut:
    """结合模板记录与已校验主体构造详情输出结构。Args: row, body。"""
    return ReportTemplateOut(
        **to_summary(row).model_dump(),
        doc_json=body.doc_json,
        metrics=body.metrics,
        page_json=body.page_json,
        api_sources=body.api_sources,
        collect_sources=body.collect_sources,
    )


def to_output(row: ReportTemplate) -> ReportTemplateOut:
    """将模板记录转换为完整详情输出结构。Args: row。"""
    return _output_with_body(row, TemplateBody.model_validate(row.body_json))


def require_valid(
    body: TemplateBody, *, dumped: dict[str, object] | None = None
) -> ValidationOut:
    """校验模板内容并返回校验结果，存在阻塞问题时抛出参数错误。

    Args: body, dumped。
    """
    result = validate_template(body, dumped=dumped)
    if not result.is_valid:
        raise ReportInvalid(
            "；".join(
                issue.message for issue in result.issues if issue.is_blocking
            )
        )
    return result


async def require_template(
    session: AsyncSession, template_id: uuid.UUID
) -> ReportTemplate:
    """按标识获取模板记录，不存在时抛出未找到错误。

    Args: session, template_id。
    """
    row = await templates.get(session, template_id)
    if row is None:
        raise ReportNotFound("报告模板不存在")
    return row


async def read_template(
    session: AsyncSession, template_id: uuid.UUID
) -> ReportTemplateOut:
    """按标识读取模板详情输出。Args: session, template_id。"""
    return to_output(await require_template(session, template_id))


async def list_templates(
    session: AsyncSession, page: PageParams, keyword: str = ""
) -> Page[ReportTemplateSummaryOut]:
    """分页查询并按关键词筛选报告模板摘要。Args: session, page, keyword。"""
    rows, total = await templates.page(session, page.offset, page.size, keyword)
    return Page[ReportTemplateSummaryOut](
        items=[to_summary(row) for row in rows],
        page=page.page,
        size=page.size,
        total=total,
    )


async def create_template(
    session: AsyncSession, payload: ReportTemplateCreateIn, actor: str
) -> ReportTemplateOut:
    """创建报告模板并记录审计。Args: session, payload, actor。"""
    dumped = payload.model_dump(exclude={"code"})
    require_valid(payload, dumped=dumped)
    row = ReportTemplate(code=payload.code, **_columns(payload, dumped))
    try:
        async with session.begin_nested():
            await templates.add(session, row)
    except IntegrityError as error:
        raise ReportConflict("模板编码已被占用") from error
    record_audit(
        session, actor, "template_created", row.id, (None, dict(dumped))
    )
    return _output_with_body(row, payload)


async def update_template(
    session: AsyncSession,
    template_id: uuid.UUID,
    payload: TemplateUpdateIn,
    actor: str,
) -> ReportTemplateOut:
    """按乐观锁版本更新报告模板并记录审计。

    Args: session, template_id, payload, actor。
    """
    row = await require_template(session, template_id)
    before = dict(row.body_json)
    dumped = payload.model_dump(exclude={"expected_version"})
    require_valid(payload, dumped=dumped)
    if not await templates.save_version(
        session,
        template_id,
        payload.expected_version,
        _columns(payload, dumped),
    ):
        raise ReportConflict("模板已被其他人修改，请重新加载后再保存")
    await session.refresh(row)
    record_audit(
        session, actor, "template_updated", row.id, (before, dict(dumped))
    )
    return _output_with_body(row, payload)


async def delete_template(
    session: AsyncSession, template_id: uuid.UUID, actor: str
) -> None:
    """删除无关联子记录的报告模板并记录审计。

    Args: session, template_id, actor。
    """
    row = await templates.get(session, template_id)
    if row is None:
        return
    if await templates.has_children(session, template_id):
        raise ReportConflict("模板仍有定时规则或生成记录，请停用模板以保留历史")
    record_audit(
        session, actor, "template_deleted", row.id, (row.body_json, None)
    )
    await templates.delete(session, row)


def _columns(
    body: TemplateBody, dumped: dict[str, object]
) -> dict[str, object]:
    """提取模板主体对应的持久化字段映射。Args: body, dumped。"""
    return {
        "name": body.name,
        "description": body.description,
        "granularity": body.granularity,
        "is_enabled": body.is_enabled,
        "body_json": dict(dumped),
    }


def record_audit(
    session: AsyncSession,
    actor: str,
    action: str,
    target: uuid.UUID,
    changes: tuple[dict[str, object] | None, dict[str, object] | None],
) -> None:
    """记录报告相关操作的审计记录。

    Args: session, actor, action, target, changes。
    """
    templates.audit(
        session,
        ReportAudit(
            actor_id=actor,
            action=action,
            target_id=target,
            trace_id=parse_traceparent(current_traceparent()) or "",
            before_json=changes[0],
            after_json=changes[1],
        ),
    )

"""报告模板与审计的数据库访问。"""

import uuid

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.report.models import (
    ReportAudit,
    ReportRender,
    ReportSchedule,
    ReportTemplate,
)


async def page(
    session: AsyncSession, offset: int, limit: int, keyword: str = ""
) -> tuple[list[ReportTemplate], int]:
    """按关键字分页查询报告模板及总数。

    Args: session, offset, limit, keyword。
    """
    query = select(ReportTemplate).order_by(
        ReportTemplate.created_at.desc(), ReportTemplate.id.desc()
    )
    total_query = select(func.count()).select_from(ReportTemplate)
    if keyword.strip():
        pattern = (
            "%"
            + keyword.strip()
            .replace("\\", "\\\\")
            .replace("%", "\\%")
            .replace("_", "\\_")
            + "%"
        )
        matches = ReportTemplate.name.ilike(pattern, escape="\\") | (
            ReportTemplate.code.ilike(pattern, escape="\\")
        )
        query = query.where(matches)
        total_query = total_query.where(matches)
    rows = await session.scalars(query.offset(offset).limit(limit))
    total = await session.scalar(total_query)
    return list(rows), total or 0


async def get(
    session: AsyncSession, template_id: uuid.UUID
) -> ReportTemplate | None:
    """按主键查询报告模板。Args: session, template_id。"""
    return await session.get(ReportTemplate, template_id)


async def get_by_code(
    session: AsyncSession, code: str
) -> ReportTemplate | None:
    """按唯一编码查询报告模板。Args: session, code。"""
    return await session.scalar(
        select(ReportTemplate).where(ReportTemplate.code == code)
    )


async def save_version(
    session: AsyncSession,
    template_id: uuid.UUID,
    version: int,
    changes: dict[str, object],
) -> bool:
    """按乐观版本更新报告模板。

    Args: session, template_id, version, changes。
    """
    result = await session.execute(
        update(ReportTemplate)
        .where(
            ReportTemplate.id == template_id,
            ReportTemplate.row_version == version,
        )
        .values(**changes, row_version=ReportTemplate.row_version + 1)
        .returning(ReportTemplate.id)
    )
    return result.scalar_one_or_none() is not None


async def has_children(session: AsyncSession, template_id: uuid.UUID) -> bool:
    """检查报告模板是否关联定时规则或生成记录。

    Args: session, template_id。
    """
    rules = await session.scalar(
        select(ReportSchedule.id)
        .where(ReportSchedule.template_id == template_id)
        .limit(1)
    )
    renders = await session.scalar(
        select(ReportRender.id)
        .where(ReportRender.template_id == template_id)
        .limit(1)
    )
    return rules is not None or renders is not None


async def add(session: AsyncSession, row: ReportTemplate) -> ReportTemplate:
    """新增报告模板记录。Args: session, row。"""
    session.add(row)
    await session.flush()
    return row


async def delete(session: AsyncSession, row: ReportTemplate) -> None:
    """删除报告模板记录。Args: session, row。"""
    await session.delete(row)
    await session.flush()


def audit(session: AsyncSession, row: ReportAudit) -> None:
    """记录一条报告操作审计条目。Args: session, row。"""
    session.add(row)

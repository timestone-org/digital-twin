"""报告模板与审计的数据库访问。"""

import uuid
from collections.abc import Mapping
from typing import cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import LIKE_ESCAPE, escape_like, ilike_ci, update_matching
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
        pattern = f"%{escape_like(keyword.strip())}%"
        matches = ilike_ci(
            ReportTemplate.name, pattern, escape=LIKE_ESCAPE
        ) | ilike_ci(ReportTemplate.code, pattern, escape=LIKE_ESCAPE)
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
    updated = await update_matching(
        session,
        ReportTemplate,
        (
            ReportTemplate.id == template_id,
            ReportTemplate.row_version == version,
        ),
        {**changes, "row_version": ReportTemplate.row_version + 1},
    )
    return updated > 0


async def has_children(session: AsyncSession, template_id: uuid.UUID) -> bool:
    """检查报告模板是否关联定时规则或生成记录。

    Args: session, template_id。
    """
    rules = await session.scalar(
        select(ReportSchedule.id)
        .where(ReportSchedule.template_id == template_id)
        .limit(1)
    )
    if rules is not None:
        return True
    renders = await session.scalar(
        select(ReportRender.id)
        .where(ReportRender.template_id == template_id)
        .limit(1)
    )
    return renders is not None


async def add(session: AsyncSession, row: ReportTemplate) -> ReportTemplate:
    """新增报告模板记录。Args: session, row。"""
    session.add(row)
    await session.flush()
    return row


async def delete(session: AsyncSession, row: ReportTemplate) -> None:
    """删除报告模板记录。Args: session, row。"""
    await session.delete(row)
    await session.flush()


async def referencing_api_connection(
    session: AsyncSession, connection_code: str
) -> list[str]:
    """查询引用了指定 API 连接编码的报告模板名称列表。

    Args: session, connection_code。
    """
    rows = await session.execute(
        select(ReportTemplate.name, ReportTemplate.body_json).order_by(
            ReportTemplate.name.asc(), ReportTemplate.id.asc()
        )
    )
    return [
        name
        for name, body in rows.tuples().all()
        if _uses_api_connection(body, connection_code)
    ]


def _uses_api_connection(body: object, connection_code: str) -> bool:
    """判断模板主体定义是否引用指定 API 连接编码。

    Args: body, connection_code。
    """
    if not isinstance(body, Mapping):
        return False
    sources = cast(Mapping[str, object], body).get("api_sources")
    if not isinstance(sources, list):
        return False
    return any(
        isinstance(source, Mapping)
        and cast(Mapping[str, object], source).get("connection")
        == connection_code
        for source in cast(list[object], sources)
    )


def audit(session: AsyncSession, row: ReportAudit) -> None:
    """记录一条报告操作审计条目。Args: session, row。"""
    session.add(row)

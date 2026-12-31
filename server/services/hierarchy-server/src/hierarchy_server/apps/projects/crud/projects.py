"""提供层级图项目与历史版本的数据访问操作。"""

from collections.abc import Mapping
from datetime import datetime
from uuid import UUID

from pydantic import JsonValue
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from hierarchy_server.apps.projects.models.projects import Project, Version
from hierarchy_server.apps.projects.schemas.projects import HISTORY_LIMIT
from lib.db import (
    dialect_name_of,
    icontains_ci,
    insert_if_absent,
    update_matching,
)


async def find_project(
    session: AsyncSession, owner: UUID, project_id: UUID
) -> Project | None:
    """按账号与项目标识查询项目。Args: session, owner, project_id。"""
    return await session.scalar(
        select(Project).where(
            Project.id == project_id, Project.owner_id == owner
        )
    )


async def project_exists(
    session: AsyncSession, owner: UUID, project_id: UUID
) -> bool:
    """检查指定账号是否拥有该项目而不加载图文档内容。

    Args: session, owner, project_id。
    """
    return (
        await session.scalar(
            select(Project.id).where(
                Project.id == project_id, Project.owner_id == owner
            )
        )
        is not None
    )


async def list_projects(
    session: AsyncSession, owner: UUID, query: str, window: tuple[int, int]
) -> tuple[list[Project], int]:
    """按账号与标题关键词分页查询项目列表及总数。

    Args: session, owner, query, window（页码, 页大小）。
    """
    statement = (
        select(Project)
        .options(
            load_only(
                Project.id,
                Project.title,
                Project.revision,
                Project.node_count,
                Project.updated_at,
                raiseload=True,
            )
        )
        .where(Project.owner_id == owner)
    )
    if query:
        statement = statement.where(icontains_ci(Project.title, query))
    total = await session.scalar(
        select(func.count()).select_from(statement.subquery())
    )
    page, size = window
    result = await session.scalars(
        statement.order_by(Project.updated_at.desc(), Project.id)
        .offset((page - 1) * size)
        .limit(size)
    )
    return list(result), total or 0


async def insert_project(
    session: AsyncSession, values: Mapping[str, object]
) -> bool:
    """插入新项目并返回是否写入成功。Args: session, values。"""
    return await insert_if_absent(
        session, Project, values, index_elements=[Project.id]
    )


async def replace_project(
    session: AsyncSession,
    owner: UUID,
    project_id: UUID,
    revision: int,
    values: Mapping[str, object],
) -> datetime | None:
    """按版本号条件更新项目并返回最新更新时间。

    Args: session, owner, project_id, revision, values。
    """
    conditions = (
        Project.id == project_id,
        Project.owner_id == owner,
        Project.revision == revision,
    )
    if dialect_name_of(session) == "postgresql":
        statement = (
            update(Project)
            .where(*conditions)
            .values(**dict(values))
            .returning(Project.updated_at)
            .execution_options(synchronize_session=False)
        )
        return await session.scalar(statement)
    updated = await update_matching(session, Project, conditions, values)
    if updated == 0:
        return None
    return await session.scalar(
        select(Project.updated_at).where(
            Project.id == project_id, Project.owner_id == owner
        )
    )


async def append_version_snapshot(
    session: AsyncSession,
    *,
    project_id: UUID,
    revision: int,
    document: dict[str, JsonValue],
) -> None:
    """按给定文档快照追加历史版本并裁剪超限版本。

    Args: session, project_id, revision, document。
    """
    session.add(
        Version(
            project_id=project_id,
            revision=revision,
            document=document,
        )
    )
    await session.flush()
    await session.execute(
        delete(Version).where(
            Version.project_id == project_id,
            Version.revision <= revision - HISTORY_LIMIT,
        )
    )


async def append_version(session: AsyncSession, project: Project) -> None:
    """追加项目当前快照并裁剪超限历史版本。Args: session, project。"""
    await append_version_snapshot(
        session,
        project_id=project.id,
        revision=project.revision,
        document=project.document,
    )


async def list_versions(
    session: AsyncSession, project_id: UUID, before: int | None, limit: int
) -> list[Version]:
    """按版本号倒序查询项目历史版本摘要。

    Args: session, project_id, before（游标版本号）, limit。
    """
    statement = (
        select(Version)
        .options(
            load_only(Version.revision, Version.created_at, raiseload=True)
        )
        .where(Version.project_id == project_id)
    )
    if before is not None:
        statement = statement.where(Version.revision < before)
    return list(
        await session.scalars(
            statement.order_by(Version.revision.desc()).limit(limit + 1)
        )
    )


async def find_version(
    session: AsyncSession, project_id: UUID, revision: int
) -> Version | None:
    """查询指定历史版本的完整项目快照。Args: session, project_id, revision。"""
    return await session.scalar(
        select(Version).where(
            Version.project_id == project_id, Version.revision == revision
        )
    )


async def remove_project(
    session: AsyncSession, owner: UUID, project_id: UUID
) -> None:
    """删除指定账号拥有的层级图项目。Args: session, owner, project_id。"""
    await session.execute(
        delete(Project).where(
            Project.id == project_id, Project.owner_id == owner
        )
    )

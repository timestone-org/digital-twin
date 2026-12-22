"""提供项目自定义主题的查询、创建、更新与删除功能。"""

import uuid
from collections.abc import Sequence
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import DbErrorKind, classify_db_error, dialect_name_of
from lib.logging import get_logger
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.errors import (
    LOCK_WAIT_EXPIRED,
    ProjectNotFound,
    ThemeNotFound,
    VersionConflict,
)
from platform_server.apps.dashboard.models import DashboardProject
from platform_server.apps.dashboard.schemas.theme import (
    ThemeCreateIn,
    ThemeOut,
    ThemeUpdateIn,
)
from platform_server.apps.dashboard.services.changes import given_changes
from platform_server.apps.dashboard.services.project_service import (
    require_project,
)

_logger = get_logger("platform.dashboard.theme")


async def list_themes(
    session: AsyncSession, *, project_id: uuid.UUID
) -> list[ThemeOut]:
    """列出指定项目下的全部自定义主题。

    Args: session, project_id。
    """
    project = await require_project(session, project_id)
    return decode_themes(project.custom_themes_json)


async def create_theme(
    session: AsyncSession, *, project_id: uuid.UUID, payload: ThemeCreateIn
) -> ThemeOut:
    """为指定项目新增一套自定义主题。

    Args: session, project_id, payload。
    """
    project = await locked_project(session, project_id)
    created = ThemeOut(
        id=uuid7(),
        name=payload.name,
        mode=payload.mode,
        tokens=payload.tokens,
    )
    themes = decode_themes(project.custom_themes_json)
    store_themes(project, [*themes, created])
    await session.flush()
    _logger.info(
        "project_theme_created",
        "项目主题已新增",
        project_id=str(project_id),
        theme_id=str(created.id),
    )
    return created


async def update_theme(
    session: AsyncSession,
    *,
    project_id: uuid.UUID,
    theme_id: uuid.UUID,
    payload: ThemeUpdateIn,
) -> ThemeOut:
    """更新指定项目的自定义主题。

    Args: session, project_id, theme_id, payload。
    """
    project = await locked_project(session, project_id)
    themes = decode_themes(project.custom_themes_json)
    position = index_of(themes, theme_id)
    updated = themes[position].model_copy(update=given_changes(payload))
    themes[position] = updated
    store_themes(project, themes)
    await session.flush()
    _logger.info(
        "project_theme_updated",
        "项目主题已更新",
        project_id=str(project_id),
        theme_id=str(theme_id),
    )
    return updated


async def delete_theme(
    session: AsyncSession, *, project_id: uuid.UUID, theme_id: uuid.UUID
) -> None:
    """删除指定项目的自定义主题。

    Args: session, project_id, theme_id。
    """
    project = await locked_project(session, project_id)
    themes = decode_themes(project.custom_themes_json)
    del themes[index_of(themes, theme_id)]
    store_themes(project, themes)
    await session.flush()
    _logger.info(
        "project_theme_deleted",
        "项目主题已删除",
        project_id=str(project_id),
        theme_id=str(theme_id),
    )


async def locked_project(
    session: AsyncSession, project_id: uuid.UUID
) -> DashboardProject:
    """获取指定项目用于更新主题，不存在或冲突时抛出异常。

    Args: session, project_id。
    """
    try:
        rows = await session.execute(
            select(DashboardProject)
            .where(DashboardProject.id == project_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    except DBAPIError as error:
        classified = classify_db_error(
            error, dialect_name=dialect_name_of(session)
        )
        is_lock_expired = (
            classified.kind
            in {DbErrorKind.LOCK_TIMEOUT, DbErrorKind.STATEMENT_TIMEOUT}
            or getattr(error.orig, "sqlstate", None) in LOCK_WAIT_EXPIRED
        )
        if not is_lock_expired:
            raise
        raise VersionConflict(
            "项目主题正在被其他人保存，请稍后重新加载再试"
        ) from error
    project = rows.scalar_one_or_none()
    if project is None:
        raise ProjectNotFound("项目不存在")
    return project


def decode_themes(raw: Sequence[Any]) -> list[ThemeOut]:
    """将原始主题集合校验并转换为主题对象列表。

    Args: raw。
    """
    return [ThemeOut.model_validate(item) for item in raw]


def store_themes(project: DashboardProject, themes: Sequence[ThemeOut]) -> None:
    """将主题列表整体写回项目对象。

    Args: project, themes。
    """
    project.custom_themes_json = [
        theme.model_dump(mode="json") for theme in themes
    ]


def index_of(themes: Sequence[ThemeOut], theme_id: uuid.UUID) -> int:
    """查找指定主题在列表中的位置，不存在时抛出未找到异常。

    Args: themes, theme_id。
    """
    for position, theme in enumerate(themes):
        if theme.id == theme_id:
            return position
    raise ThemeNotFound("项目下没有这个自定义主题")

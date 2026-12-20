"""验证并发新增项目自定义主题时不丢失写入且繁忙时返回冲突。"""

import asyncio
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import pytest
from sqlalchemy import delete, select, text

from lib.db import Database
from platform_server.apps.dashboard.errors import VersionConflict
from platform_server.apps.dashboard.models import DashboardProject
from platform_server.apps.dashboard.schemas.theme import ThemeCreateIn
from platform_server.apps.dashboard.services import theme_service
from platform_server.settings import DB_SCHEMA, Settings

pytestmark = pytest.mark.requires_postgres

LOCK_WAIT_TIMEOUT_S = 30.0  # 并发测试等待超时秒数


@dataclass(frozen=True)
class LiveProject:
    """封装并发测试使用的项目标识与数据库连接。"""

    database: Database
    project_id: uuid.UUID


@pytest.fixture
async def live_project(settings: Settings) -> AsyncIterator[LiveProject]:
    """创建并在测试结束后清理独立项目夹具。Args: settings。"""
    database = Database(dsn=settings.dsn(), search_path=DB_SCHEMA)
    project = DashboardProject(name="并发主题")
    async with database.session() as session:
        session.add(project)
        await session.flush()
        project_id = project.id
    yield LiveProject(database=database, project_id=project_id)
    async with database.session() as session:
        await session.execute(
            delete(DashboardProject).where(DashboardProject.id == project_id)
        )
    await database.dispose()


async def add_theme(
    live: LiveProject, name: str, *, timeout_setting: str | None = None
) -> None:
    """向项目新增一套主题。Args: live, name, timeout_setting。"""
    async with live.database.session() as session:
        if timeout_setting is not None:
            await session.execute(
                text("SELECT set_config(:setting, '50ms', true)"),
                {"setting": timeout_setting},
            )
        await theme_service.create_theme(
            session,
            project_id=live.project_id,
            payload=ThemeCreateIn(name=name, mode="dark", tokens={}),
        )


async def names_in(live: LiveProject) -> set[str]:
    """读取项目当前保存的全部主题名称集合。Args: live。"""
    async with live.database.session() as session:
        themes = await theme_service.list_themes(
            session, project_id=live.project_id
        )
    return {theme.name for theme in themes}


@pytest.mark.usefixtures("app_context")
async def test_two_themes_added_at_the_same_time_both_survive(
    live_project: LiveProject,
) -> None:
    """验证同时新增两套主题时两者均被保留。Args: live_project。"""
    await asyncio.wait_for(
        asyncio.gather(
            add_theme(live_project, "甲"), add_theme(live_project, "乙")
        ),
        timeout=LOCK_WAIT_TIMEOUT_S,
    )
    assert await names_in(live_project) == {"甲", "乙"}


@pytest.mark.usefixtures("app_context")
async def test_a_crowd_adding_themes_at_once_loses_none_of_them(
    live_project: LiveProject,
) -> None:
    """验证多个并发请求新增主题时均不丢失。Args: live_project。"""
    wanted = {f"配色{index}" for index in range(6)}
    await asyncio.wait_for(
        asyncio.gather(*(add_theme(live_project, name) for name in wanted)),
        timeout=LOCK_WAIT_TIMEOUT_S,
    )
    assert await names_in(live_project) == wanted


@pytest.mark.usefixtures("app_context")
@pytest.mark.parametrize(
    "timeout_setting", ["lock_timeout", "statement_timeout"]
)
async def test_a_busy_project_returns_a_conflict_and_preserves_existing_themes(
    live_project: LiveProject, timeout_setting: str
) -> None:
    """验证项目繁忙超时时返回冲突且保留原有主题。

    Args: live_project, timeout_setting。
    """
    await add_theme(live_project, "原有主题")
    async with live_project.database.session() as holder:
        await holder.execute(
            select(DashboardProject.id)
            .where(DashboardProject.id == live_project.project_id)
            .with_for_update()
        )
        with pytest.raises(VersionConflict) as conflict:
            await add_theme(
                live_project, "另一个主题", timeout_setting=timeout_setting
            )

    assert conflict.value.http_status == 409
    assert await names_in(live_project) == {"原有主题"}
    await add_theme(live_project, "另一个主题")
    assert await names_in(live_project) == {"原有主题", "另一个主题"}

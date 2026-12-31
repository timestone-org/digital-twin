"""验证并发写入同一大屏时的串行化、冲突返回与等待超时契约。"""

import asyncio
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database, PoolProfile
from platform_server.apps.dashboard.errors import (
    NodeNotFound,
    VersionConflict,
)
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas import (
    NodeCreateIn,
    NodeOut,
    NodeUpdateIn,
    ReplaceLayoutIn,
)
from platform_server.apps.dashboard.services import (
    dashboard_service,
    load_module_catalog,
    node_service,
)
from platform_server.apps.dashboard.services.layout_service import (
    replace_layout,
)
from platform_server.apps.dashboard.services.point_catalog import (
    StaticPointCatalog,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
)

pytestmark = pytest.mark.requires_postgres

WAIT_BUDGET_S = 30  # 并发用例等待预算（秒）
WAIT_PROFILE = PoolProfile(  # 并发用例专用超时配置
    statement_timeout_ms=WAIT_BUDGET_S * 1000,
    lock_timeout_ms=WAIT_BUDGET_S * 1000,
)
CONTEXT = ValidationContext(  # 大屏节点与布局校验上下文
    catalog=load_module_catalog(), points=StaticPointCatalog()
)
# 默认测试节点载荷
NODE = {"module_type": "header", "x": 0, "y": 0, "w": 10, "h": 10}


@dataclass(frozen=True)
class Screen:
    """供并发写入测试使用的独立大屏资源描述。"""

    database: Database
    dsn: str
    project_id: uuid.UUID
    dashboard_id: uuid.UUID


@pytest.fixture
async def screen(db_session: AsyncSession) -> AsyncIterator[Screen]:
    """创建并在用例结束后清理供并发测试使用的空大屏。

    Args: db_session。
    """
    dsn = db_session.get_bind().engine.url.render_as_string(hide_password=False)
    database = Database(
        dsn=dsn,
        profile=WAIT_PROFILE,
        search_path="platform",
    )
    async with database.session() as session:
        project = DashboardProject(name=f"并发{uuid.uuid4().hex}")
        session.add(project)
        await session.flush()
        dashboard = Dashboard(project_id=project.id, name="主屏")
        session.add(dashboard)
        await session.flush()
        case = Screen(database, dsn, project.id, dashboard.id)
    try:
        yield case
    finally:
        async with database.session() as session:
            await session.execute(
                delete(Dashboard).where(Dashboard.id == case.dashboard_id)
            )
            await session.execute(
                delete(DashboardProject).where(
                    DashboardProject.id == case.project_id
                )
            )
        await database.dispose()


def layout(version: int, node_id: uuid.UUID) -> ReplaceLayoutIn:
    """构造仅含单个节点的整树替换载荷。

    Args: version, node_id。
    """
    return ReplaceLayoutIn.model_validate(
        {
            "expected_version": version,
            "nodes": [{**NODE, "id": str(node_id)}],
        }
    )


async def save(case: Screen, payload: ReplaceLayoutIn) -> None:
    """在独立会话中执行一次整树替换。

    Args: case, payload。
    """
    async with case.database.session() as session:
        await replace_layout(
            session,
            dashboard_id=case.dashboard_id,
            payload=payload,
            context=CONTEXT,
        )


async def add_node(case: Screen) -> NodeOut:
    """在独立会话中新增一个节点。Args: case。"""
    async with case.database.session() as session:
        return await node_service.create_node(
            session,
            dashboard_id=case.dashboard_id,
            payload=NodeCreateIn.model_validate(NODE),
            context=CONTEXT,
        )


async def stored(case: Screen) -> tuple[int, list[uuid.UUID]]:
    """读取大屏当前版本号与节点标识列表。Args: case。"""
    async with case.database.session() as session:
        version = await session.execute(
            select(Dashboard.row_version).where(
                Dashboard.id == case.dashboard_id
            )
        )
        nodes = await session.execute(
            select(DashboardNode.id).where(
                DashboardNode.dashboard_id == case.dashboard_id
            )
        )
        return version.scalar_one(), list(nodes.scalars().all())


async def queued_behind(case: Screen, holder: AsyncSession) -> None:
    """等待直至出现被当前持有会话阻塞的并发请求。

    Args: case, holder。
    """
    process_id = await holder.scalar(text("SELECT pg_backend_pid()"))
    async with asyncio.timeout(WAIT_BUDGET_S), case.database.session() as peer:
        is_queued = False
        while not is_queued:
            is_queued = bool(
                await peer.scalar(
                    text(
                        "SELECT count(*) > 0 FROM pg_stat_activity "
                        "WHERE :process_id = ANY(pg_blocking_pids(pid))"
                    ),
                    {"process_id": process_id},
                )
            )


async def test_the_later_of_two_saves_on_one_version_gets_a_conflict(
    screen: Screen,
) -> None:
    """验证基于同一版本的两次并发保存中后到者收到冲突。

    Args: screen。
    """
    winner = uuid.uuid4()
    async with screen.database.session() as session:
        await replace_layout(
            session,
            dashboard_id=screen.dashboard_id,
            payload=layout(1, winner),
            context=CONTEXT,
        )
        later = asyncio.create_task(save(screen, layout(1, uuid.uuid4())))
        await queued_behind(screen, session)

    with pytest.raises(VersionConflict):
        await later
    assert await stored(screen) == (2, [winner])


async def test_two_single_writes_both_advance_the_version(
    screen: Screen,
) -> None:
    """验证两次并发新增节点均成功并各自推进版本号。

    Args: screen。
    """
    async with screen.database.session() as session:
        await node_service.create_node(
            session,
            dashboard_id=screen.dashboard_id,
            payload=NodeCreateIn.model_validate(NODE),
            context=CONTEXT,
        )
        later = asyncio.create_task(add_node(screen))
        await queued_behind(screen, session)

    await later
    version, nodes = await stored(screen)
    assert (version, len(nodes)) == (3, 2)


async def test_a_node_write_queued_behind_a_delete_answers_404(
    screen: Screen,
) -> None:
    """验证节点被并发移除后排队更新该节点返回未找到异常。

    Args: screen。
    """
    created = await add_node(screen)
    async with screen.database.session() as session:
        await replace_layout(
            session,
            dashboard_id=screen.dashboard_id,
            payload=layout(2, uuid.uuid4()),
            context=CONTEXT,
        )
        later = asyncio.create_task(_touch(screen, created.id))
        await queued_behind(screen, session)

    with pytest.raises(NodeNotFound):
        await later


@pytest.mark.parametrize(
    ("statement_ms", "lock_ms"),
    [(200, 3000), (3000, 200)],
    ids=["statement_timeout_first", "lock_timeout_first"],
)
async def test_a_write_that_runs_out_of_wait_budget_gets_a_conflict(
    screen: Screen, statement_ms: int, lock_ms: int
) -> None:
    """验证并发写等待超时时统一抛出版本冲突异常。

    Args: screen, statement_ms, lock_ms。
    """
    tight = Database(
        dsn=screen.dsn,
        profile=PoolProfile(
            statement_timeout_ms=statement_ms, lock_timeout_ms=lock_ms
        ),
        search_path="platform",
    )
    try:
        async with screen.database.session() as holder:
            await dashboard_service.locked_dashboard(
                holder, screen.dashboard_id
            )
            with pytest.raises(VersionConflict):
                async with tight.session() as queued:
                    await dashboard_service.locked_dashboard(
                        queued, screen.dashboard_id
                    )
    finally:
        await tight.dispose()


async def _touch(case: Screen, node_id: uuid.UUID) -> None:
    """在独立会话中更新指定节点的层级属性。

    Args: case, node_id。
    """
    async with case.database.session() as session:
        await node_service.update_node(
            session,
            node_id=node_id,
            payload=NodeUpdateIn(z_index=1),
            context=CONTEXT,
        )

"""校验推进大屏版本号的各写路径加锁顺序、锁超时映射与缺失资源错误契约。"""

import uuid
from collections.abc import AsyncIterator, Awaitable, Callable

import pytest
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from platform_server.apps.dashboard.errors import (
    BindingNotFound,
    DashboardNotFound,
    NodeNotFound,
    VersionConflict,
)
from platform_server.apps.dashboard.models import Dashboard, DashboardNode
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    BindingUpdateIn,
    DashboardUpdateIn,
    NodeCreateIn,
    NodeUpdateIn,
)
from platform_server.apps.dashboard.schemas.transfer import DashboardImportIn
from platform_server.apps.dashboard.services import (
    binding_service,
    dashboard_service,
    node_service,
    transfer_service,
)
from platform_server.apps.dashboard.services.state import load_state
from unit.dashboard_sqlite import (
    CONTEXT,
    StatementLog,
    open_engine,
    seed_binding,
    seed_dashboard,
    seed_node,
)

Write = Callable[[AsyncSession, Dashboard, DashboardNode], Awaitable[object]]
MISSING = uuid.UUID("0198f0c0-0000-7000-8000-00000000dead")  # 不存在资源 ID


@pytest.fixture
async def engine() -> AsyncIterator[AsyncEngine]:
    """提供测试用异步数据库引擎。"""
    async for opened in open_engine():
        yield opened


@pytest.fixture
async def session(engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    """提供测试用异步数据库会话。

    Args: engine。
    """
    async with AsyncSession(engine, expire_on_commit=False) as opened:
        yield opened


class QueuedStatementError(Exception):
    """模拟携带 SQLSTATE 属性的驱动层异常。"""

    def __init__(self, sqlstate: str) -> None:
        """初始化异常并记录 SQLSTATE 状态码。

        Args: sqlstate。
        """
        super().__init__(sqlstate)
        self.sqlstate = sqlstate


def fail_with(
    session: AsyncSession, sqlstate: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """将指定会话的语句执行替换为抛出给定 SQLSTATE 错误。

    Args: session, sqlstate, monkeypatch。
    """

    async def execute(*_args: object, **_kwargs: object) -> None:
        """抛出预置 SQLSTATE 的数据库异常。

        Args: _args, _kwargs。
        """
        raise DBAPIError("SELECT", {}, QueuedStatementError(sqlstate))

    monkeypatch.setattr(session, "execute", execute)


@pytest.mark.parametrize("sqlstate", ["57014", "55P03"])
async def test_a_lock_wait_that_runs_out_answers_the_conflict(
    session: AsyncSession, sqlstate: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证锁等待超时或语句超时映射为版本冲突异常。

    Args: session, sqlstate, monkeypatch。
    """
    fail_with(session, sqlstate, monkeypatch)
    with pytest.raises(VersionConflict):
        await dashboard_service.locked_dashboard(session, MISSING)


async def test_any_other_database_failure_is_not_dressed_up_as_a_conflict(
    session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证非超时类数据库错误保持原始异常向上传播。

    Args: session, monkeypatch。
    """
    fail_with(session, "08006", monkeypatch)
    with pytest.raises(DBAPIError):
        await dashboard_service.locked_dashboard(session, MISSING)


async def _update_dashboard(
    session: AsyncSession, dashboard: Dashboard, _node: DashboardNode
) -> object:
    """执行更新大屏写操作。

    Args: session, dashboard, _node。
    """
    return await dashboard_service.update_dashboard(
        session,
        dashboard_id=dashboard.id,
        payload=DashboardUpdateIn(name="改名"),
    )


async def _create_node(
    session: AsyncSession, dashboard: Dashboard, _node: DashboardNode
) -> object:
    """执行创建节点写操作。

    Args: session, dashboard, _node。
    """
    return await node_service.create_node(
        session,
        dashboard_id=dashboard.id,
        payload=NodeCreateIn.model_validate(
            {"module_type": "header", "x": 0, "y": 0, "w": 10, "h": 10}
        ),
        context=CONTEXT,
    )


async def _update_node(
    session: AsyncSession, _dashboard: Dashboard, node: DashboardNode
) -> object:
    """执行更新节点写操作。

    Args: session, _dashboard, node。
    """
    return await node_service.update_node(
        session,
        node_id=node.id,
        payload=NodeUpdateIn(z_index=3),
        context=CONTEXT,
    )


async def _delete_node(
    session: AsyncSession, _dashboard: Dashboard, node: DashboardNode
) -> object:
    """执行删除节点写操作。

    Args: session, _dashboard, node。
    """
    await node_service.delete_node(session, node_id=node.id)
    return None


async def _create_binding(
    session: AsyncSession, _dashboard: Dashboard, node: DashboardNode
) -> object:
    """执行创建绑定写操作。

    Args: session, _dashboard, node。
    """
    return await binding_service.create_binding(
        session,
        node_id=node.id,
        payload=BindingCreateIn(
            field_key="anchorValues[1].value",
            source_kind="static",
            static_value_json=2,
        ),
        context=CONTEXT,
    )


async def _update_binding(
    session: AsyncSession, _dashboard: Dashboard, node: DashboardNode
) -> object:
    """执行更新绑定写操作。

    Args: session, _dashboard, node。
    """
    binding = await _binding_id_of(session, node)
    return await binding_service.update_binding(
        session,
        binding_id=binding,
        payload=BindingUpdateIn(static_value_json=5),
        context=CONTEXT,
    )


async def _delete_binding(
    session: AsyncSession, _dashboard: Dashboard, node: DashboardNode
) -> object:
    """执行删除绑定写操作。

    Args: session, _dashboard, node。
    """
    binding = await _binding_id_of(session, node)
    await binding_service.delete_binding(session, binding_id=binding)
    return None


async def _binding_id_of(
    session: AsyncSession, node: DashboardNode
) -> uuid.UUID:
    """读取指定节点的首条绑定 ID。

    Args: session, node。
    """
    state = await load_state(session, node.dashboard_id)
    session.expunge_all()
    return state.bindings_of(node.id)[0].id


async def _import_over(
    session: AsyncSession, dashboard: Dashboard, _node: DashboardNode
) -> object:
    """执行覆盖导入大屏写操作。

    Args: session, dashboard, _node。
    """
    document = await transfer_service.export_dashboard(
        session, dashboard_id=dashboard.id
    )
    session.expunge_all()
    return await transfer_service.import_dashboard(
        session,
        DashboardImportIn(
            project_id=dashboard.project_id,
            payload=document,
            target_dashboard_id=dashboard.id,
        ),
        context=CONTEXT,
    )


@pytest.mark.parametrize(
    "write",
    [
        _update_dashboard,
        _create_node,
        _update_node,
        _delete_node,
        _create_binding,
        _update_binding,
        _delete_binding,
        _import_over,
    ],
)
async def test_every_versioned_write_locks_the_dashboard_row(
    session: AsyncSession, write: Write
) -> None:
    """验证各版本化写操作都会先对大屏行加锁。

    Args: session, write。
    """
    dashboard = await seed_dashboard(session)
    node = await seed_node(session, dashboard)
    await seed_binding(session, node)
    log = StatementLog()
    log.attach(session)

    await write(session, dashboard, node)

    assert log.first_lock_at() is not None


async def test_a_node_is_loaded_only_after_its_dashboard_is_locked(
    session: AsyncSession,
) -> None:
    """验证更新节点时先锁定大屏行再加载节点详情。

    Args: session。
    """
    dashboard = await seed_dashboard(session)
    node = await seed_node(session, dashboard)
    session.expunge_all()
    log = StatementLog()
    log.attach(session)

    await node_service.update_node(
        session,
        node_id=node.id,
        payload=NodeUpdateIn(z_index=3),
        context=CONTEXT,
    )

    lock_at = log.first_lock_at()
    assert lock_at is not None
    assert not any(
        "dashboard_nodes.module_type" in statement
        for statement in log.statements[:lock_at]
    )


async def test_a_missing_dashboard_still_answers_404(
    session: AsyncSession,
) -> None:
    """验证锁定不存在的大屏时抛出未找到异常。

    Args: session。
    """
    with pytest.raises(DashboardNotFound):
        await dashboard_service.locked_dashboard(session, MISSING)


async def test_a_missing_node_still_answers_404(
    session: AsyncSession,
) -> None:
    """验证删除不存在的节点时抛出未找到异常。

    Args: session。
    """
    with pytest.raises(NodeNotFound):
        await node_service.delete_node(session, node_id=MISSING)


async def test_a_missing_binding_still_answers_404(
    session: AsyncSession,
) -> None:
    """验证删除不存在的绑定时抛出未找到异常。

    Args: session。
    """
    with pytest.raises(BindingNotFound):
        await binding_service.delete_binding(session, binding_id=MISSING)

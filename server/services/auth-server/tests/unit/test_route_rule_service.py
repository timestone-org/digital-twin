"""验证路由规则写路径在事务提交后才失效缓存及并发读防回滚契约。"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import route_rule_crud
from auth_server.apps.auth.models import RouteRule, User
from auth_server.apps.auth.schemas import (
    RouteRuleCreateIn,
    RouteRuleUpdateIn,
)
from auth_server.apps.auth.services import route_rule_service as rules_module
from auth_server.apps.auth.services.identity import Identity, Operation
from auth_server.apps.auth.services.route_rule_service import (
    RouteRuleCache,
    create_rule,
    delete_rule,
    update_rule,
)
from lib.db import run_after_commit_hooks
from lib.testing import FrozenClock

NOW = datetime(2026, 8, 14, 9, 0, tzinfo=UTC)  # 固定测试基准时间
RULE_ID = uuid.UUID("00000000-0000-4000-8000-000000000002")  # 测试规则标识
OPERATION = Operation(  # 测试操作上下文
    operator=Identity(
        user=User(id=uuid.UUID(int=1), username="admin"),
        role_codes=frozenset(),
        direct_codes=frozenset(),
        builtin_codes=frozenset(),
    )
)


class FakeSession:
    """提供会话登记表与新增刷盘接口的测试替身。"""

    def __init__(self) -> None:
        """初始化会话信息字典。"""
        self.info: dict[str, object] = {}

    def add(self, row: object) -> None:
        """为新增路由规则分配测试标识。

        Args: row。
        """
        if isinstance(row, RouteRule):
            row.id = RULE_ID

    async def flush(self) -> None:
        """模拟异步刷盘操作。"""
        return None  # noqa: RET501


def stored_rule() -> RouteRule:
    """构造测试用路由规则记录。"""
    return RouteRule(
        id=RULE_ID,
        path_pattern="/api/v1/platform/things*",
        http_method="GET",
        permission_codes=["user:view"],
        match_mode="all",
        priority=100,
        is_enabled=True,
    )


class Reads:
    """统计路由规则回源读取次数的测试计数器。"""

    def __init__(self) -> None:
        """初始化回源计数。"""
        self.count = 0

    async def list_enabled(self, _session: AsyncSession) -> list[RouteRule]:
        """递增回源计数并返回空规则列表。

        Args: _session。
        """
        self.count += 1
        return []


@pytest.fixture
def reads(monkeypatch: pytest.MonkeyPatch) -> Reads:
    """替换路由规则依赖并返回回源计数夹具。

    Args: monkeypatch。
    """
    tracker = Reads()

    async def get(_session: AsyncSession, _rule_id: uuid.UUID) -> RouteRule:
        """返回预设路由规则。

        Args: _session, _rule_id。
        """
        return stored_rule()

    async def delete(_session: AsyncSession, _rule: RouteRule) -> None:
        """模拟删除路由规则。

        Args: _session, _rule。
        """
        return None  # noqa: RET501

    async def resolve(_session: AsyncSession, _codes: frozenset[str]) -> None:
        """模拟解析权限码标识。

        Args: _session, _codes。
        """
        return None  # noqa: RET501

    def present(rule: RouteRule) -> RouteRule:
        """原样返回路由规则对象。

        Args: rule。
        """
        return rule

    monkeypatch.setattr(route_rule_crud, "list_enabled", tracker.list_enabled)
    monkeypatch.setattr(route_rule_crud, "get", get)
    monkeypatch.setattr(route_rule_crud, "delete", delete)
    monkeypatch.setattr(rules_module, "resolve_permission_ids", resolve)
    monkeypatch.setattr(rules_module, "to_route_rule_out", present)
    return tracker


Write = Callable[[AsyncSession, RouteRuleCache], Awaitable[object]]


async def write_create(session: AsyncSession, cache: RouteRuleCache) -> object:
    """调用新增路由规则写操作。

    Args: session, cache。
    """
    payload = RouteRuleCreateIn(
        path_pattern="/api/v1/platform/things*",
        http_method="GET",
        permission_codes=["user:view"],
        priority=100,
    )
    return await create_rule(session, OPERATION, payload=payload, cache=cache)


async def write_update(session: AsyncSession, cache: RouteRuleCache) -> object:
    """调用更新路由规则写操作。

    Args: session, cache。
    """
    return await update_rule(
        session,
        OPERATION,
        rule_id=RULE_ID,
        payload=RouteRuleUpdateIn(priority=120),
        cache=cache,
    )


async def write_delete(session: AsyncSession, cache: RouteRuleCache) -> object:
    """调用删除路由规则写操作。

    Args: session, cache。
    """
    return await delete_rule(session, OPERATION, rule_id=RULE_ID, cache=cache)


WRITES = [write_create, write_update, write_delete]  # 待测写操作集合


@pytest.mark.parametrize("write", WRITES)
async def test_a_read_before_commit_does_not_reload_and_recache(
    write: Write, reads: Reads
) -> None:
    """验证事务提交前的读取不会触发回源重载缓存。

    Args: write, reads。
    """
    session = cast("AsyncSession", FakeSession())
    cache = RouteRuleCache(clock=FrozenClock(NOW))
    await cache.rules(session)
    await write(session, cache)
    await cache.rules(session)
    assert reads.count == 1


@pytest.mark.parametrize("write", WRITES)
async def test_the_next_read_after_commit_reloads(
    write: Write, reads: Reads
) -> None:
    """验证事务提交后的下次读取会回源重载缓存。

    Args: write, reads。
    """
    session = cast("AsyncSession", FakeSession())
    cache = RouteRuleCache(clock=FrozenClock(NOW))
    await cache.rules(session)
    await write(session, cache)
    await run_after_commit_hooks(session)
    await cache.rules(session)
    assert reads.count == 2


@pytest.mark.parametrize("should_warm_cache", [True, False])
async def test_inflight_read_cannot_restore_an_invalidated_snapshot(
    monkeypatch: pytest.MonkeyPatch, should_warm_cache: bool
) -> None:
    """验证进行中的回源读取无法覆盖已失效的新缓存快照。

    Args: monkeypatch, should_warm_cache。
    """
    first_read = asyncio.Event()
    release = asyncio.Event()
    reads = 0
    older = stored_rule()
    current = stored_rule()
    current.priority = 120

    async def list_enabled(_session: AsyncSession) -> list[RouteRule]:
        """按调用序号返回旧规则或新规则快照。

        Args: _session。
        """
        nonlocal reads
        reads += 1
        if reads == 1:
            first_read.set()
            await release.wait()
            return [older]
        return [current]

    monkeypatch.setattr(route_rule_crud, "list_enabled", list_enabled)
    cache = RouteRuleCache(clock=FrozenClock(NOW))
    session = cast("AsyncSession", FakeSession())
    loading = asyncio.create_task(cache.rules(session))
    try:
        await asyncio.wait_for(first_read.wait(), timeout=5)
        cache.invalidate()
        if should_warm_cache:
            assert [row.priority for row in await cache.rules(session)] == [120]
    finally:
        release.set()
        await asyncio.wait_for(loading, timeout=5)

    assert [row.priority for row in await cache.rules(session)] == [120]
    assert reads == 2


async def test_route_rule_cache_returns_presorted_immutable_tuple(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证规则缓存装载时一次性按匹配全序排序并返回不可变元组。

    Args: monkeypatch。
    """
    low = stored_rule()
    low.path_pattern = "/api/v1/platform/*"
    low.priority = 10
    high = stored_rule()
    high.path_pattern = "/api/v1/platform/dashboards*"
    high.priority = 80

    async def list_enabled(_session: AsyncSession) -> list[RouteRule]:
        """返回未按匹配优先级排列的规则列表。

        Args: _session。
        """
        return [low, high]

    monkeypatch.setattr(route_rule_crud, "list_enabled", list_enabled)
    cache = RouteRuleCache(clock=FrozenClock(NOW))
    session = cast("AsyncSession", FakeSession())
    cached = await cache.rules(session)
    assert isinstance(cached, tuple)
    assert [item.priority for item in cached] == [80, 10]
    assert await cache.rules(session) is cached

"""采集数据源与点位列表默认排序及无冗余排序参数契约。"""

import inspect
import uuid
from collections.abc import AsyncIterator

import httpx

from lib.auth import CallerContext
from lib.crypto import SecretCipher
from lib.web import PageParams, create_app
from platform_server import deps as platform_deps
from platform_server.apps.collect import deps as collect_deps
from platform_server.apps.collect.api import collect_sources
from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.apps.collect.crud import point as point_crud_module
from platform_server.apps.collect.crud import source as source_crud_module
from platform_server.apps.collect.crud.point import PointLookup
from platform_server.apps.collect.services import (
    point_query,
    point_service,
    source_service,
)
from platform_server.apps.collect.services.command_bus import CommandBus
from platform_server.apps.collect.services.point_query import (
    PointFilters,
    PointQueryContext,
)
from platform_server.apps.collect.services.source_service import SourceContext
from platform_server.apps.collect.services.state_source import SourceStateSource
from platform_server.settings import API_PREFIX
from unit.collect_fakes import FakeCommandTransport, FakeHistorySource
from unit.collect_sqlite_fakes import (
    make_collect_point,
    make_collect_source,
    open_collect_sqlite,
)
from unit.publish_fakes import FakeRealtime, FakeSnapshotSource

VIEWER_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000c1")  # 测试只读用户 ID
SMALL_SOURCE_ID = uuid.UUID("0192f0d0-0000-7000-8000-000000000010")  # 较小源 ID
LARGE_SOURCE_ID = uuid.UUID("0192f0d0-0000-7000-8000-000000000020")  # 较大源 ID


def _source_context() -> SourceContext:
    """构造用于数据源列表查询测试的服务上下文。"""
    return SourceContext(
        states=SourceStateSource(history=FakeHistorySource()),
        cipher=SecretCipher(
            "unit-test-collect-list-ordering-0123456789",
            label="collect-credential",
        ),
        realtime=FakeRealtime(),
        bus=CommandBus(
            transport=FakeCommandTransport(),
            browse_timeout_s=5.0,
            command_timeout_s=5.0,
            subtree_timeout_s=10.0,
        ),
    )


def test_collect_crud_and_services_remove_unused_sort_plumbing() -> None:
    """验证采集列表 CRUD 与服务层不再保留未暴露的排序映射和死参数。"""
    assert not hasattr(source_crud_module, "SORTABLE")
    assert not hasattr(point_crud_module, "SORTABLE")
    assert (
        "sort" not in inspect.signature(source_service.list_sources).parameters
    )
    assert "sort" not in inspect.signature(point_service.list_points).parameters


async def test_list_sources_orders_by_default_code_via_service_and_route() -> (
    None
):
    """验证数据源列表服务与路由按默认编码升序稳定返回分页结果。"""
    sessions = await open_collect_sqlite()
    context = _source_context()
    try:
        async with sessions.session() as session:
            for code in ("src-z", "src-a", "src-m"):
                session.add(make_collect_source(code=code, name=f"名称-{code}"))

        async with sessions.session() as session:
            page = await source_service.list_sources(
                session,
                context,
                filters=(None, None, None),
                page=PageParams(page=1, size=10),
            )
        assert page.total == 3
        assert [item.code for item in page.items] == [
            "src-a",
            "src-m",
            "src-z",
        ]

        app = create_app(
            title="Collect Source List Test",
            prefix=API_PREFIX,
            routers=(collect_sources.router,),
        )
        caller = CallerContext(
            user_id=VIEWER_ID,
            username="viewer",
            role="viewer",
            permissions=frozenset({COLLECT_VIEW}),
        )

        async def yield_session() -> AsyncIterator[object]:
            """向路由注入内存 SQLite 测试会话。"""
            async with sessions.session() as session:
                yield session

        app.dependency_overrides[platform_deps.get_session] = yield_session
        app.dependency_overrides[collect_deps.get_source_context] = (
            lambda: context
        )
        app.dependency_overrides[platform_deps.get_caller] = lambda: caller

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://testserver"
        ) as client:
            response = await client.get(f"{API_PREFIX}/collect-sources")
        assert response.status_code == 200
        body = response.json()["data"]
        assert body["total"] == 3
        assert [item["code"] for item in body["items"]] == [
            "src-a",
            "src-m",
            "src-z",
        ]
    finally:
        await sessions.dispose()


async def test_list_points_orders_by_default_source_and_code() -> None:
    """验证点位服务与全量状态查询均按默认源标识和编码升序返回。"""
    sessions = await open_collect_sqlite()
    try:
        async with sessions.session() as session:
            large_source = make_collect_source(code="src-large", name="源大")
            large_source.id = LARGE_SOURCE_ID
            small_source = make_collect_source(code="src-small", name="源小")
            small_source.id = SMALL_SOURCE_ID
            session.add_all([large_source, small_source])
            await session.flush()
            session.add_all(
                [
                    make_collect_point(LARGE_SOURCE_ID, code="p-b", name="点B"),
                    make_collect_point(LARGE_SOURCE_ID, code="p-a", name="点A"),
                    make_collect_point(SMALL_SOURCE_ID, code="p-z", name="点Z"),
                    make_collect_point(SMALL_SOURCE_ID, code="p-a", name="点A"),
                ]
            )

        expected = [
            (SMALL_SOURCE_ID, "p-a"),
            (SMALL_SOURCE_ID, "p-z"),
            (LARGE_SOURCE_ID, "p-a"),
            (LARGE_SOURCE_ID, "p-b"),
        ]
        async with sessions.session() as session:
            direct = await point_service.list_points(
                session,
                lookup=PointLookup(),
                page=PageParams(page=1, size=10),
            )
            via_query = await point_query.list_points(
                session,
                PointQueryContext(
                    snapshots=FakeSnapshotSource(),
                    states=SourceStateSource(history=FakeHistorySource()),
                ),
                filters=PointFilters(status="all"),
                page=PageParams(page=1, size=10),
            )
        assert direct.total == 4
        assert [(item.source_id, item.code) for item in direct.items] == (
            expected
        )
        assert via_query.total == 4
        assert [(item.source_id, item.code) for item in via_query.items] == (
            expected
        )
    finally:
        await sessions.dispose()

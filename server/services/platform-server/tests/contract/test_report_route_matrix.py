"""验证报告服务路由权限声明、幂等头边界与依赖上下文构造一致。"""

import uuid
from types import SimpleNamespace
from typing import cast

from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from contract.test_route_matrix import iter_routes
from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.stream import StreamLike
from platform_server.apps.report.api import ROUTERS
from platform_server.apps.report.deps import import_context, manage_write_gate
from platform_server.container import Container
from platform_server.deps import REQUIRED_CODES_ATTR, get_idempotency_key
from platform_server.settings import API_PREFIX

IDEMPOTENT_ROUTES = frozenset(  # 声明 Idempotency-Key 的报告写端点集合
    {
        ("POST", f"{API_PREFIX}/report-templates"),
        ("POST", f"{API_PREFIX}/report-templates:import"),
        ("POST", f"{API_PREFIX}/report-api-connections"),
        ("POST", f"{API_PREFIX}/report-schedules"),
        ("POST", f"{API_PREFIX}/report-renders"),
    }
)


def expected(method: str, path: str) -> frozenset[str]:
    """计算指定报告路由应声明的权限码集合。Args: method, path。"""
    if path.endswith("/files") or (
        method == "POST" and path.endswith("/report-renders")
    ):
        return frozenset(("report:render",))
    if method == "GET":
        return frozenset(("report:view",))
    if "/report-schedules" in path:
        return frozenset(("report:schedule",))
    return frozenset(("report:manage",))


def test_report_routes_have_complete_permission_gates():
    """验证所有报告路由均完整声明预期权限守卫。"""
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    routes = list(iter_routes(app))
    assert len(routes) >= 18
    for route in routes:
        declared = set()
        pending = [route.dependant]
        while pending:
            dependency = pending.pop()
            declared.update(getattr(dependency.call, REQUIRED_CODES_ATTR, ()))
            pending.extend(dependency.dependencies)
        for method in route.methods:
            assert frozenset(declared) == expected(method, route.path), (
                method,
                route.path,
            )


def test_only_idempotent_report_routes_declare_idempotency_header() -> None:
    """验证仅真正执行幂等重放的报告端点声明 Idempotency-Key 请求头。"""
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    declared_idempotent: set[tuple[str, str]] = set()
    for route in iter_routes(app):
        calls = set()
        pending = [route.dependant]
        while pending:
            dependency = pending.pop()
            calls.add(dependency.call)
            pending.extend(dependency.dependencies)
        if get_idempotency_key in calls:
            for method in route.methods:
                declared_idempotent.add((method, route.path))
    assert declared_idempotent == IDEMPOTENT_ROUTES


def test_report_manage_write_gate_and_import_context_bind_dependencies() -> (
    None
):
    """验证报告管理写闸门与导入上下文依赖正确装配会话与端口。"""
    session = cast(AsyncSession, object())
    store = cast(ObjectStore, object())
    stream = cast(StreamLike, object())
    container = cast(
        Container,
        SimpleNamespace(
            idempotency=object(),
            settings=SimpleNamespace(dataset_bucket_timezone="Asia/Shanghai"),
        ),
    )
    user_id = uuid.uuid4()
    caller = CallerContext(
        user_id=user_id,
        username="admin",
        role="admin",
        permissions=frozenset(("report:manage",)),
    )
    gate = manage_write_gate(container, caller, "idem-1", session)
    assert gate.receipt_session is session
    assert gate.idempotency_key == "idem-1"
    imported = import_context(container, caller, "idem-2", store, stream)
    assert imported.store is store
    assert imported.render.actor == str(user_id)
    assert imported.render.idempotency_key == "idem-2"
    assert imported.render.timezone == "Asia/Shanghai"

"""验证采集配置管理依赖拆细、证书无库执行与幂等键工厂契约。"""

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession

from collectwire.opcua import CertificateDiscoveryOut
from lib.auth import CallerContext
from lib.idempotency import IdempotencyStore
from lib.logging.context import (
    LogContext,
    current_log_context,
    use_log_context,
)
from lib.testing import InMemoryCache
from lib.web import create_app
from platform_server import deps as platform_deps
from platform_server.apps.collect import deps as collect_deps
from platform_server.apps.collect.api import collect_points, collect_sources
from platform_server.apps.collect.catalog import COLLECT_MANAGE
from platform_server.apps.collect.errors import IdempotencyKeyRequired
from platform_server.apps.collect.schemas.source import ClientCertificateOut
from platform_server.container import Container
from platform_server.settings import API_PREFIX

USER_ID = uuid.UUID("0192f0d0-0000-7000-8000-0000000000a1")  # 测试用户 ID
NOW = datetime(2026, 8, 15, 10, 0, tzinfo=UTC)  # 固定测试时间戳


def _caller(permissions: frozenset[str] = frozenset()) -> CallerContext:
    """构造测试用调用者身份上下文。Args: permissions。"""
    return CallerContext(
        user_id=USER_ID,
        username="manager",
        role="admin",
        permissions=permissions,
    )


def _route_calls(app: FastAPI) -> dict[tuple[str, str], set[object]]:
    """收集应用各路由依赖树中的全部依赖函数集合。Args: app。"""
    found: dict[tuple[str, str], set[object]] = {}
    stack: list[Any] = list(app.routes)
    while stack:
        item = stack.pop()
        if isinstance(item, APIRoute):
            calls: set[object] = set()
            pending = list(item.dependant.dependencies)
            while pending:
                dependency = pending.pop()
                calls.add(dependency.call)
                pending.extend(dependency.dependencies)
            for method in item.methods or set():
                found[(method, item.path)] = calls
        for attribute in ("routes", "original_router"):
            nested = getattr(item, attribute, None)
            if nested is not None:
                stack.extend(nested if isinstance(nested, list) else [nested])
    return found


def test_collect_route_dependencies_match_real_resource_boundaries() -> None:
    """验证采集路由按真实资源边界拆细主库、向量库与幂等键依赖。"""
    app = FastAPI()
    app.include_router(collect_sources.router)
    app.include_router(collect_points.router)
    calls = _route_calls(app)

    for suffix in (":discover-certificate", ":read-client-certificate"):
        deps = calls[("POST", f"{API_PREFIX}/collect-sources{suffix}")]
        assert collect_deps.get_manage_bus_context in deps
        assert platform_deps.get_session not in deps
        assert platform_deps.get_vector_session not in deps
        assert platform_deps.get_idempotency_key not in deps

    for suffix in (":create-client-certificate", ":replace-client-certificate"):
        deps = calls[("POST", f"{API_PREFIX}/collect-sources{suffix}")]
        assert collect_deps.get_certificate_issue_context in deps
        assert platform_deps.get_idempotency_key in deps
        assert platform_deps.get_session not in deps
        assert platform_deps.get_vector_session not in deps

    for route_key in (
        ("POST", f"{API_PREFIX}/collect-sources"),
        ("POST", f"{API_PREFIX}/collect-points"),
        ("POST", f"{API_PREFIX}/collect-points:import"),
    ):
        deps = calls[route_key]
        assert collect_deps.get_manage_context in deps
        assert platform_deps.get_session in deps
        assert platform_deps.get_idempotency_key in deps
        assert platform_deps.get_vector_session not in deps

    for route_key in (
        ("PATCH", f"{API_PREFIX}/collect-sources/{{source_id}}"),
        ("PATCH", f"{API_PREFIX}/collect-points/{{point_id}}"),
    ):
        deps = calls[route_key]
        assert collect_deps.get_update_manage_context in deps
        assert platform_deps.get_session in deps
        assert platform_deps.get_vector_session not in deps
        assert platform_deps.get_idempotency_key not in deps

    for route_key in (
        ("DELETE", f"{API_PREFIX}/collect-sources/{{source_id}}"),
        ("DELETE", f"{API_PREFIX}/collect-points/{{point_id}}"),
        ("POST", f"{API_PREFIX}/collect-points:batch-delete"),
    ):
        deps = calls[route_key]
        assert collect_deps.get_delete_manage_context in deps
        assert platform_deps.get_vector_session in deps
        assert platform_deps.get_idempotency_key not in deps


async def test_split_manage_contexts_bind_user_and_preserve_invariants() -> (
    None
):
    """验证拆分后的采集依赖均绑定用户日志上下文并保留回执与窗口语义。"""
    store = IdempotencyStore(cache=InMemoryCache(), namespace="collect-test")
    bus = object()
    notifier = object()
    milvus = object()
    container = cast(
        "Container",
        SimpleNamespace(
            idempotency=store,
            command_bus=bus,
            plan_notifier=notifier,
            vector_milvus_client=milvus,
        ),
    )
    caller = _caller(frozenset({COLLECT_MANAGE}))
    request = cast(
        "Any", SimpleNamespace(client=SimpleNamespace(host="10.0.0.1"))
    )
    session = cast("AsyncSession", object())
    vector_session = cast("AsyncSession", object())

    with use_log_context(LogContext(trace_id="b" * 32)):
        bus_ctx = await collect_deps.get_manage_bus_context(container, caller)
        assert bus_ctx.bus is bus
        assert bus_ctx.caller is caller
        assert current_log_context().user_id == str(USER_ID)

    with use_log_context(LogContext(trace_id="c" * 32)):
        cert_ctx = await collect_deps.get_certificate_issue_context(
            container, caller, "cert-key-1"
        )
        assert cert_ctx.bus is bus
        assert cert_ctx.idempotency_key == "cert-key-1"
        assert cert_ctx.idempotency.should_reserve_full_window is True
        assert cert_ctx.receipt_session is None
        assert current_log_context().user_id == str(USER_ID)

    with use_log_context(LogContext(trace_id="d" * 32)):
        manage_ctx = await collect_deps.get_manage_context(
            request, container, caller, "create-key-1", session
        )
        assert manage_ctx.receipt_session is session
        assert manage_ctx.idempotency_key == "create-key-1"
        assert manage_ctx.audit_actor.source_ip == "10.0.0.1"
        assert current_log_context().user_id == str(USER_ID)

    with use_log_context(LogContext(trace_id="e" * 32)):
        update_ctx = await collect_deps.get_update_manage_context(
            request, container, caller
        )
        assert update_ctx.bus is bus
        assert update_ctx.plans is notifier
        assert update_ctx.audit_actor.id == USER_ID
        assert current_log_context().user_id == str(USER_ID)

    with use_log_context(LogContext(trace_id="f" * 32)):
        delete_ctx = await collect_deps.get_delete_manage_context(
            request, container, caller, vector_session
        )
        assert delete_ctx.plans is notifier
        assert delete_ctx.vector_session is vector_session
        assert delete_ctx.vector_client is milvus
        assert current_log_context().user_id == str(USER_ID)

    with use_log_context(LogContext(trace_id="0" * 32)):
        write_ctx = await collect_deps.get_write_value_context(
            request, container, caller, "write-key-1"
        )
        assert write_ctx.idempotency.should_reserve_full_window is True
        assert write_ctx.receipt_session is None
        assert write_ctx.idempotency_key == "write-key-1"


def test_require_idempotency_key_factory_preserves_messages() -> None:
    """验证幂等键依赖工厂按场景保留中文提示并在有值时直接透传。"""
    cert_dep = collect_deps.require_idempotency_key(
        "证书操作必须提供 Idempotency-Key"
    )
    write_dep = collect_deps.require_idempotency_key(
        "下发写值必须带 Idempotency-Key 请求头"
    )
    assert cert_dep("key-1") == "key-1"
    assert write_dep("key-2") == "key-2"
    with pytest.raises(IdempotencyKeyRequired, match="证书操作必须提供"):
        cert_dep(None)
    with pytest.raises(IdempotencyKeyRequired, match="下发写值必须带"):
        write_dep(None)


async def test_certificate_routes_execute_without_database_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证证书发现、读取与签发路由不触碰数据库会话且保留幂等与防缓存头。

    Args: monkeypatch。
    """
    cert_out = ClientCertificateOut(
        subject="CN=Collector",
        issuer="CN=Collector",
        application_uri="urn:test:collector",
        sha256="a" * 64,
        not_valid_before=NOW,
        not_valid_after=NOW,
        certificate_der="AQID",
        can_replace=True,
    )
    discovery_out = CertificateDiscoveryOut(
        sha256="b" * 64,
        certificate_der="AQID",
        application_uri="urn:test:server",
    )
    issue_calls: list[object] = []

    async def fake_read(_bus: object) -> ClientCertificateOut:
        """返回预置客户端证书。Args: _bus。"""
        return cert_out

    async def fake_issue(_bus: object, issue: object) -> ClientCertificateOut:
        """记录证书签发请求并返回预置证书。Args: _bus, issue。"""
        issue_calls.append(issue)
        return cert_out

    monkeypatch.setattr(collect_sources, "read_client_certificate", fake_read)
    monkeypatch.setattr(collect_sources, "issue_client_certificate", fake_issue)

    bus = SimpleNamespace(
        discover_certificate=AsyncMock(return_value=discovery_out)
    )
    store = IdempotencyStore(cache=InMemoryCache(), namespace="cert-route-test")
    container = cast(
        "Container",
        SimpleNamespace(command_bus=bus, idempotency=store),
    )
    app = create_app(
        title="Collect Cert Route Test",
        prefix=API_PREFIX,
        routers=(collect_sources.router,),
    )
    caller = _caller(frozenset({COLLECT_MANAGE}))

    async def forbid_session() -> AsyncSession:
        """在证书接口误触数据库会话时立即失败。"""
        raise AssertionError("证书接口不应请求数据库会话")

    app.dependency_overrides[platform_deps.get_session] = forbid_session
    app.dependency_overrides[platform_deps.get_container] = lambda: container
    app.dependency_overrides[platform_deps.get_caller] = lambda: caller

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as client:
        discovered = await client.post(
            f"{API_PREFIX}/collect-sources:discover-certificate",
            json={"endpoint": "opc.tcp://127.0.0.1:4840"},
        )
        assert discovered.status_code == 200
        assert discovered.json()["data"]["sha256"] == "b" * 64

        read_resp = await client.post(
            f"{API_PREFIX}/collect-sources:read-client-certificate"
        )
        assert read_resp.status_code == 200
        assert read_resp.headers["cache-control"] == "no-store"

        missing_key = await client.post(
            f"{API_PREFIX}/collect-sources:create-client-certificate"
        )
        assert missing_key.status_code == 400
        assert missing_key.json()["code"] == 41114

        for _ in range(2):
            created = await client.post(
                f"{API_PREFIX}/collect-sources:create-client-certificate",
                headers={"Idempotency-Key": "cert-create-1"},
            )
            assert created.status_code == 200
            assert created.headers["cache-control"] == "no-store"
        assert len(issue_calls) == 1

        replaced = await client.post(
            f"{API_PREFIX}/collect-sources:replace-client-certificate",
            json={"expected_sha256": "a" * 64, "confirmed": True},
            headers={"Idempotency-Key": "cert-replace-1"},
        )
        assert replaced.status_code == 200
        assert len(issue_calls) == 2

"""提供统一装配中间件、异常处理器、探针与生命周期的应用工厂。"""

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass

from fastapi import APIRouter, FastAPI
from fastapi.responses import JSONResponse
from starlette.types import Lifespan

from lib.errors.handlers import register_exception_handlers
from lib.lifespan import LifespanHook, LifespanRunner, ReadinessGate
from lib.logging.logger import get_logger
from lib.web.middleware import RequestContextMiddleware

_logger = get_logger("lib.web.bootstrap")

READINESS_PROBE_TIMEOUT_S = 3.0  # 单项就绪探针超时秒数


@dataclass(frozen=True)
class ReadinessProbe:
    """描述就绪探针中的单项依赖检查。"""

    name: str
    check: Callable[[], Awaitable[bool]]


def _health_paths(prefix: str) -> frozenset[str]:
    """生成指定前缀下的存活与就绪探针路径集合。

    Args: prefix。
    """
    return frozenset({f"{prefix}/health", f"{prefix}/ready"})


async def _probe_all(probes: Sequence[ReadinessProbe]) -> list[str]:
    """执行全部就绪探针并返回未通过项的名称列表。

    Args: probes。
    """
    failed: list[str] = []
    for probe in probes:
        try:
            async with asyncio.timeout(READINESS_PROBE_TIMEOUT_S):
                healthy = await probe.check()
        except Exception as error:
            _logger.warning(
                "readiness_probe_failed",
                "就绪探针异常",
                probe=probe.name,
                error=error,
            )
            healthy = False
        if not healthy:
            failed.append(probe.name)
    return failed


def _mount_probes(
    app: FastAPI,
    *,
    prefix: str,
    gate: ReadinessGate,
    probes: Sequence[ReadinessProbe],
) -> None:
    """向应用注册存活与就绪探针路由。

    Args: app, prefix, gate, probes。
    """

    async def health() -> JSONResponse:
        """响应服务存活探针请求。"""
        return JSONResponse(status_code=200, content={"status": "alive"})

    async def ready() -> JSONResponse:
        """检查门控状态与依赖探针并响应服务就绪状态。"""
        failed = await _probe_all(probes) if gate.is_ready else []
        if not gate.is_ready:
            return JSONResponse(
                status_code=503,
                content={"status": "not_ready", "reason": gate.reason},
            )
        if failed:
            return JSONResponse(
                status_code=503,
                content={"status": "not_ready", "failed": failed},
            )
        return JSONResponse(status_code=200, content={"status": "ready"})

    router = APIRouter(prefix=prefix, tags=["probe"])
    router.add_api_route("/health", health, methods=["GET"], summary="存活探针")
    router.add_api_route("/ready", ready, methods=["GET"], summary="就绪探针")
    app.include_router(router)


@dataclass(frozen=True)
class Runtime:
    """描述进程生命周期相关的启动钩子、就绪探针与排空时限。"""

    lifespan_hooks: Sequence[LifespanHook] = ()
    readiness_probes: Sequence[ReadinessProbe] = ()
    drain_timeout_s: float = 20.0


DEFAULT_RUNTIME = Runtime()  # 默认进程运行时配置


@dataclass(frozen=True)
class ApiSurface:
    """描述一组独立发布的路由、接口文档与探针集合。"""

    title: str
    prefix: str
    routers: Sequence[APIRouter]
    readiness_probes: Sequence[ReadinessProbe] = ()
    lifespan_hooks: Sequence[LifespanHook] = ()


def _new_app(
    *, title: str, prefix: str | None, lifespan: Lifespan[FastAPI] | None = None
) -> FastAPI:
    """创建按前缀配置文档路径与生命周期的应用实例。

    Args: title, prefix, lifespan。
    """
    return FastAPI(
        title=title,
        docs_url=f"{prefix}/docs" if prefix is not None else None,
        redoc_url=f"{prefix}/redoc" if prefix is not None else None,
        openapi_url=f"{prefix}/openapi.json" if prefix is not None else None,
        lifespan=lifespan,
    )


def _include_surface(
    app: FastAPI, surface: ApiSurface, gate: ReadinessGate
) -> None:
    """将独立发布路由集合挂载到主应用。

    Args: app, surface, gate。
    """
    contract = _new_app(title=surface.title, prefix=surface.prefix)
    _mount_probes(
        contract,
        prefix=surface.prefix,
        gate=gate,
        probes=surface.readiness_probes,
    )
    for router in surface.routers:
        contract.include_router(router)
    app.include_router(contract.router)


def create_app(
    *,
    title: str,
    prefix: str,
    routers: Sequence[APIRouter] = (),
    runtime: Runtime = DEFAULT_RUNTIME,
    surfaces: Sequence[ApiSurface] = (),
) -> FastAPI:
    """按统一约定装配并返回应用实例。

    Args: title, prefix（主路径前缀）, routers, runtime, surfaces（独立契约）。
    """
    runner = LifespanRunner(
        hooks=(
            *runtime.lifespan_hooks,
            *(hook for surface in surfaces for hook in surface.lifespan_hooks),
        ),
        drain_timeout_s=runtime.drain_timeout_s,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
        """管理应用的启动与关停生命周期。

        Args: _app。
        """
        await runner.startup()
        try:
            yield
        finally:
            await runner.shutdown()

    app = _new_app(
        title=title,
        prefix=None if surfaces else prefix,
        lifespan=lifespan,
    )
    app.state.lifespan_runner = runner
    health_paths = _health_paths(prefix).union(
        *(_health_paths(surface.prefix) for surface in surfaces)
    )
    app.add_middleware(RequestContextMiddleware, health_paths=health_paths)
    register_exception_handlers(app)
    _mount_probes(
        app, prefix=prefix, gate=runner.gate, probes=runtime.readiness_probes
    )
    for router in routers:
        app.include_router(router)
    for surface in surfaces:
        _include_surface(app, surface, runner.gate)
    return app

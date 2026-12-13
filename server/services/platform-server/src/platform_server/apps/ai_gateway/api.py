"""模型管理旧地址与 OpenAPI 的兼容入口，业务由 AI 服务执行。"""

import json
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, FastAPI, Request, Response

from lib.auth.edge_headers import IDENTITY_HEADERS
from lib.errors import DependencyUnavailable, NotFound
from platform_server.deps import get_container, require, require_service_key

PUBLIC = frozenset(
    ("content-type", "idempotency-key", *(h.lower() for h in IDENTITY_HEADERS))
)
SERVICE = frozenset({"content-type", "x-service-key"})
INTERNAL = (
    ("/internal/v1/platform/llm-catalog", "GET"),
    ("/internal/v1/platform/llm-credentials/{provider_id}:token", "POST"),
)


@lru_cache(maxsize=1)
def _contract() -> dict[str, Any]:
    """只读取从 AI 路由生成的公开契约。"""
    raw = Path(__file__).with_name("management.json").read_bytes()
    return dict(json.loads(raw))


async def _forward(request: Request) -> Response:
    """原样转交公开操作，内部操作仍须核验服务密钥。Args: request。"""
    client = get_container(request).ai
    if client is None:
        raise DependencyUnavailable("本部署未启用 AI 服务")
    path = request.scope["path"]
    if any(part in {".", ".."} for part in path.split("/")):
        raise NotFound("未知模型管理路径")
    allow = SERVICE if path.startswith("/internal/") else PUBLIC
    headers = {
        key: value for key, value in request.headers.items() if key in allow
    }
    target = quote(path, safe="/:") + (
        "?" + request.url.query if request.url.query else ""
    )
    answer = await client.forward(
        request.method, target, headers, await request.body()
    )
    return Response(
        content=answer.content,
        status_code=answer.status_code,
        headers={
            key: value
            for key, value in answer.headers.items()
            if key in {"content-type", "location", "retry-after"}
        },
    )


def _router() -> APIRouter:
    router = APIRouter(include_in_schema=False)
    for path, actions in _contract()["paths"].items():
        for method in actions:
            permission = "llm:view" if method == "get" else "llm:manage"
            router.add_api_route(
                path,
                _forward,
                methods=[method.upper()],
                dependencies=[Depends(require(permission))],
            )
    for path, method in INTERNAL:
        router.add_api_route(
            path,
            _forward,
            methods=[method],
            dependencies=[Depends(require_service_key)],
        )
    return router


def install_gateway(app: FastAPI) -> None:
    """按原路径发布目录契约，拒绝同名定义冲突。Args: app。"""
    app.include_router(_router())
    original = app.openapi

    def schema() -> dict[str, Any]:
        result = original()
        contract = _contract()
        result["paths"].update(contract["paths"])
        components = result["components"]["schemas"]
        for name, definition in contract["components"]["schemas"].items():
            if name in components and components[name] != definition:
                raise ValueError(f"模型管理契约重名 {name}")
            components[name] = definition
        return result

    app.openapi = schema

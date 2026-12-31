"""模型供应商相关的 HTTP 路由汇总。"""

from fastapi import APIRouter

from ai_server.apps.llm_providers.api import (
    internal,
    llm_credentials,
    llm_provider_kinds,
    llm_providers,
    llm_purposes,
)

ROUTERS: tuple[APIRouter, ...] = (  # 模块对外暴露的路由集合
    llm_provider_kinds.router,
    llm_providers.router,
    llm_credentials.router,
    llm_purposes.router,
    internal.router,
)

__all__ = ["ROUTERS"]

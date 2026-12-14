"""HTTP 路由。业务不写在这里，路由函数只做取参 → 调 service → 包封。"""

from fastapi import APIRouter

from platform_server.apps.runtime_params.api import runtime_params
from platform_server.apps.runtime_params.catalog import MODULE_ROUTES

ROUTERS: tuple[APIRouter, ...] = (
    runtime_params.router,
    *(
        runtime_params.module_router(name, *route)
        for name, route in MODULE_ROUTES.items()
    ),
)

__all__ = ["ROUTERS"]

"""运行参数模块的 HTTP 路由汇总。"""

from fastapi import APIRouter

from platform_server.apps.runtime_params.api import runtime_params
from platform_server.apps.runtime_params.catalog import MODULE_ROUTES

ROUTERS: tuple[APIRouter, ...] = (  # 运行参数相关路由器列表
    runtime_params.router,
    *(
        runtime_params.module_router(name, *route)
        for name, route in MODULE_ROUTES.items()
    ),
)

__all__ = ["ROUTERS"]

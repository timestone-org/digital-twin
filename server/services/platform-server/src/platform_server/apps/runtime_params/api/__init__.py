"""运行参数模块的 HTTP 路由汇总。"""

from fastapi import APIRouter

from platform_server.apps.runtime_params.api import runtime_params

ROUTERS: tuple[APIRouter, ...] = tuple(  # 运行参数相关路由器列表
    runtime_params.section_router(spec) for spec in runtime_params.ROUTE_SPECS
)

__all__ = ["ROUTERS"]

"""汇总实例模块的 HTTP 路由集合。"""

from fastapi import APIRouter

from opcua_server.apps.instance.api import (
    instances,
    internal,
    nodes,
    publish_params,
    security,
)

ROUTERS: tuple[APIRouter, ...] = (  # 实例模块路由列表
    instances.router,
    internal.router,
    nodes.router,
    publish_params.router,
    security.router,
)

__all__ = ["ROUTERS"]

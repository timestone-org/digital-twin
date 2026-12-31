"""HTTP 路由。业务不写在这里，路由函数只做取参 → 调 service → 包封。"""

from fastapi import APIRouter

from platform_server.apps.assets.api import (
    assets,
    effect_plugins,
    effects,
    replacement,
)

ROUTERS: tuple[APIRouter, ...] = (  # 素材面汇总注册的 HTTP 路由
    assets.router,
    effects.router,
    effect_plugins.router,
    replacement.router,
)

__all__ = ["ROUTERS"]

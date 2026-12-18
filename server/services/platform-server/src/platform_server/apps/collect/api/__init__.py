"""HTTP 路由。业务不写在这里，路由函数只做取参 → 调 service → 包封。"""

from fastapi import APIRouter

from platform_server.apps.collect.api import (
    collect_points,
    collect_runtime_params,
    collect_sources,
    internal,
    point_embeddings,
    point_histories,
    point_matches,
)

ROUTERS: tuple[APIRouter, ...] = (
    collect_sources.router,
    collect_points.router,
    collect_runtime_params.router,
    point_embeddings.router,
    point_histories.router,
    point_matches.router,
    # ⚠ 内部面挂在 `/internal/v1/`，走服务级密钥而不是权限码：它要挡的是
    # 「任何人」，而权限码挂在人身上（ADR-0005）
    internal.router,
)

__all__ = ["ROUTERS"]

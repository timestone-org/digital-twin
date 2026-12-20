"""采集配置面的 HTTP 路由汇总。"""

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

ROUTERS: tuple[APIRouter, ...] = (  # 采集域对外与内部路由集合
    collect_sources.router,
    collect_points.router,
    collect_runtime_params.router,
    point_embeddings.router,
    point_histories.router,
    point_matches.router,
    internal.router,
)

__all__ = ["ROUTERS"]

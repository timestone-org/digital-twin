"""汇总大屏子应用对外暴露的 HTTP 路由集合。"""

from fastapi import APIRouter

from platform_server.apps.dashboard.api import (
    dashboard_authoring_ops,
    dashboard_batch_ops,
    dashboard_bindings,
    dashboard_nodes,
    dashboard_p2_ops,
    dashboard_projects,
    dashboard_share,
    dashboard_snapshots,
    dashboard_templates,
    dashboard_thumbnails,
    dashboard_transfer,
    dashboard_twin2d_ops,
    dashboards,
    module_types,
    node_edits,
    project_themes,
    public_dashboards,
)

ROUTERS: tuple[APIRouter, ...] = (  # 大屏模块路由集合
    dashboard_projects.router,
    project_themes.router,
    dashboards.router,
    node_edits.router,
    dashboard_transfer.router,
    dashboard_share.router,
    dashboard_snapshots.router,
    dashboard_batch_ops.router,
    dashboard_authoring_ops.router,
    dashboard_twin2d_ops.router,
    dashboard_p2_ops.router,
    dashboard_thumbnails.router,
    dashboard_nodes.router,
    dashboard_bindings.router,
    dashboard_templates.router,
    module_types.router,
    public_dashboards.router,
)

__all__ = ["ROUTERS"]

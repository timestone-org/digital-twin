"""汇总导出 HVAC 模块的全部 HTTP 路由。"""

from fastapi import APIRouter

from platform_server.apps.hvac.api import (
    ac_compliance,
    ac_data,
    ac_model_maintenance,
    ac_models,
    ac_publications,
    ac_shutdowns,
    ac_startups,
    ac_units,
    rooms,
    workshops,
)

ROUTERS: tuple[APIRouter, ...] = (  # HVAC 路由集合
    workshops.router,
    rooms.router,
    ac_units.router,
    ac_data.router,
    ac_compliance.router,
    ac_startups.router,
    ac_shutdowns.router,
    ac_models.router,
    ac_model_maintenance.router,
    ac_publications.router,
)

__all__ = ["ROUTERS"]

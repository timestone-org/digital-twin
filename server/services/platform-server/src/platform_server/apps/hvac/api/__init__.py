"""HTTP 路由。业务不写在这里，路由函数只做取参 → 调 service → 包封。"""

from fastapi import APIRouter

from platform_server.apps.hvac.api import (
    ac_compliance,
    ac_data,
    ac_model_maintenance,
    ac_models,
    ac_publications,
    ac_startups,
    ac_units,
    rooms,
    workshops,
)

ROUTERS: tuple[APIRouter, ...] = (
    workshops.router,
    rooms.router,
    ac_units.router,
    ac_data.router,
    ac_compliance.router,
    ac_startups.router,
    ac_models.router,
    ac_model_maintenance.router,
    ac_publications.router,
)

__all__ = ["ROUTERS"]

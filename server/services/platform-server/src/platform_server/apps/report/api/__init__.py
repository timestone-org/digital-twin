"""报告路由集合。"""

from platform_server.apps.report.api.assets import router as assets
from platform_server.apps.report.api.connections import router as connections
from platform_server.apps.report.api.imports import router as imports
from platform_server.apps.report.api.renders import router as renders
from platform_server.apps.report.api.schedules import router as schedules
from platform_server.apps.report.api.templates import router as templates

# 报告模块注册的全部路由
ROUTERS = (templates, renders, schedules, imports, connections, assets)

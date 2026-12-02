"""HTTP 路由。业务不写在这里，路由函数只做取参 → 调 service → 包封。"""

from fastapi import APIRouter

from platform_server.apps.modeling.api import (
    modeling_bdm,
    modeling_builtin_templates,
    modeling_commands,
    modeling_deployments,
    modeling_folders,
    modeling_instances,
    modeling_management,
    modeling_models,
    modeling_operators,
    modeling_pipeline_folders,
    modeling_pipelines,
    modeling_runs,
    modeling_schedules,
    modeling_templates,
    modeling_transfer,
    open_models,
)

ROUTERS: tuple[APIRouter, ...] = (
    modeling_bdm.router,
    modeling_builtin_templates.router,
    modeling_commands.router,
    modeling_operators.router,
    modeling_transfer.router,
    modeling_pipeline_folders.router,
    modeling_pipelines.router,
    modeling_templates.router,
    modeling_instances.router,
    modeling_management.router,
    modeling_runs.router,
    modeling_schedules.router,
    modeling_folders.router,
    modeling_models.versions,
    modeling_models.bindings,
    modeling_deployments.deployments,
    # ⚠ 对外调用面：账号鉴权（用户 APIKey）+ 部署配额，见 ADR-0062
    open_models.open_models,
)

__all__ = ["ROUTERS"]

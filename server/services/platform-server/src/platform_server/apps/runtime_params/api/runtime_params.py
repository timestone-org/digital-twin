"""运行参数面（大屏 scope）。读用 `dashboard:view`，写用 `dashboard:edit`。

⚠ 分组已按写权限码拆成两条路由：本文件只服务 `DASHBOARD_SCOPE`，采集/归档
两组走 `apps/collect/api/collect_runtime_params.py`（`collect:*` 码）。闸 2 的
声明是挂在路由上的静态属性，它看不见路径参数里的分组名，一条路由声明不出
两个码——分组落错路由就是拿大屏的码改采集参数。
"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.runtime_params.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_SCOPE,
    DASHBOARD_VIEW,
)
from platform_server.apps.runtime_params.deps import (
    get_session,
    get_settings,
    require,
)
from platform_server.apps.runtime_params.schemas import (
    RuntimeParamOut,
    RuntimeParamWriteIn,
)
from platform_server.apps.runtime_params.services import param_service
from platform_server.settings import API_PREFIX, Settings

router = APIRouter(
    prefix=f"{API_PREFIX}/runtime-params", tags=["runtime-param"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
SettingsDep = Annotated[Settings, Depends(get_settings)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
WriteDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]


@router.get(
    "",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="运行参数目录与当前取值",
)
async def list_runtime_params(
    session: SessionDep,
    settings: SettingsDep,
    _viewer: ViewDep,
    section: str | None = None,
) -> ApiResponse[list[RuntimeParamOut]]:
    """列出运行参数。给了 `section` 就只回那一组。

    Args: session, settings, _viewer, section。
    """
    return ok(
        await param_service.read_items(
            session, settings=settings, section=section, scope=DASHBOARD_SCOPE
        )
    )


@router.put(
    "/{section}",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="修改一组运行参数",
)
async def replace_runtime_params(
    section: str,
    payload: RuntimeParamWriteIn,
    session: SessionDep,
    settings: SettingsDep,
    writer: WriteDep,
) -> ApiResponse[list[RuntimeParamOut]]:
    """改一个分组里的若干项。没给的项不动，改回默认值即删掉覆盖行。

    Args: section, payload, session, settings, writer。
    """
    param_service.require_in_scope(section, DASHBOARD_SCOPE)
    state = await param_service.write_section(
        session,
        settings=settings,
        section=section,
        payload=payload,
        caller=writer,
    )
    return ok(state, message="运行参数已更新")


@router.post(
    "/{section}:reset",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="恢复一组运行参数的默认值",
)
async def reset_runtime_params(
    section: str,
    session: SessionDep,
    settings: SettingsDep,
    writer: WriteDep,
) -> ApiResponse[list[RuntimeParamOut]]:
    """删掉该分组的覆盖行，此后重新跟随环境变量。

    Args: section, session, settings, writer。
    """
    param_service.require_in_scope(section, DASHBOARD_SCOPE)
    state = await param_service.reset_section(
        session, settings=settings, section=section, actor=str(writer.user_id)
    )
    return ok(state, message="运行参数已恢复默认")


def module_router(name: str, path: str, view: str, manage: str) -> APIRouter:
    routes = APIRouter(prefix=f"{API_PREFIX}/{path}", tags=["runtime-param"])

    @routes.get("", summary="读取业务运行参数")
    async def read(
        session: SessionDep,
        settings: SettingsDep,
        _viewer: Annotated[CallerContext, Depends(require(view))],
        section: str | None = None,
    ) -> ApiResponse[list[RuntimeParamOut]]:
        state = await param_service.read_items(
            session, settings=settings, section=section, scope=(name,)
        )
        return ok(state)

    @routes.put("/{section}", summary="设置业务运行参数")
    async def write(
        section: str,
        payload: RuntimeParamWriteIn,
        session: SessionDep,
        settings: SettingsDep,
        writer: Annotated[CallerContext, Depends(require(manage))],
    ) -> ApiResponse[list[RuntimeParamOut]]:
        param_service.require_in_scope(section, (name,))
        state = await param_service.write_section(
            session,
            settings=settings,
            section=section,
            payload=payload,
            caller=writer,
        )
        return ok(state)

    @routes.post("/{section}:reset", summary="恢复业务运行参数默认值")
    async def reset(
        section: str,
        session: SessionDep,
        settings: SettingsDep,
        writer: Annotated[CallerContext, Depends(require(manage))],
    ) -> ApiResponse[list[RuntimeParamOut]]:
        param_service.require_in_scope(section, (name,))
        state = await param_service.reset_section(
            session,
            settings=settings,
            section=section,
            actor=str(writer.user_id),
        )
        return ok(state)

    return routes

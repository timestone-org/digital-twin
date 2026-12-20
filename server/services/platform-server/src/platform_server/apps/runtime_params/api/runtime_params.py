"""运行参数 HTTP 路由，提供参数目录读取、修改与恢复默认接口。"""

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
    """列出当前作用域内的运行参数。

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
    """更新指定分组的运行参数覆盖值。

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
    """恢复指定分组运行参数的默认值。

    Args: section, session, settings, writer。
    """
    param_service.require_in_scope(section, DASHBOARD_SCOPE)
    state = await param_service.reset_section(
        session, settings=settings, section=section, actor=str(writer.user_id)
    )
    return ok(state, message="运行参数已恢复默认")


def module_router(name: str, path: str, view: str, manage: str) -> APIRouter:
    """构造业务模块运行参数路由器。Args: name, path, view, manage。"""
    routes = APIRouter(prefix=f"{API_PREFIX}/{path}", tags=["runtime-param"])

    @routes.get("", summary="读取业务运行参数")
    async def read(
        session: SessionDep,
        settings: SettingsDep,
        _viewer: Annotated[CallerContext, Depends(require(view))],
        section: str | None = None,
    ) -> ApiResponse[list[RuntimeParamOut]]:
        """读取业务模块运行参数。Args: session, settings, _viewer, section。"""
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
        """更新业务模块运行参数。

        Args: section, payload, session, settings, writer。
        """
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
        """恢复业务模块运行参数默认值。

        Args: section, session, settings, writer。
        """
        param_service.require_in_scope(section, (name,))
        state = await param_service.reset_section(
            session,
            settings=settings,
            section=section,
            actor=str(writer.user_id),
        )
        return ok(state)

    return routes

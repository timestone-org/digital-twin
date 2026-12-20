"""采集与归档运行参数 HTTP 路由，提供参数查询、修改与恢复默认接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.apps.collect.deps import (
    WriteContext,
    get_container,
    get_manage_context,
    get_session,
    require,
)
from platform_server.apps.collect.services import runtime_param_face
from platform_server.apps.runtime_params.services import (
    RuntimeParamOut,
    RuntimeParamWriteIn,
)
from platform_server.container import Container
from platform_server.settings import API_PREFIX, Settings

router = APIRouter(
    prefix=f"{API_PREFIX}/collect-runtime-params", tags=["collect-source"]
)

REASON_PARAMS_CHANGED = "runtime_params_changed"  # 运行参数变更通知原因


def get_settings(
    container: Annotated[Container, Depends(get_container)],
) -> Settings:
    """获取当前进程的配置对象。

    Args: container。
    """
    return container.settings


SessionDep = Annotated[AsyncSession, Depends(get_session)]
SettingsDep = Annotated[Settings, Depends(get_settings)]
ViewDep = Annotated[CallerContext, Depends(require(COLLECT_VIEW))]
ManageDep = Annotated[WriteContext, Depends(get_manage_context)]


@router.get(
    "",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="采集/归档运行参数目录与当前取值",
)
async def list_collect_runtime_params(
    session: SessionDep,
    settings: SettingsDep,
    _viewer: ViewDep,
    section: str | None = None,
) -> ApiResponse[list[RuntimeParamOut]]:
    """列出采集与归档运行参数，可按分组筛选。

    Args: session, settings, _viewer, section。
    """
    return ok(
        await runtime_param_face.read_items(
            session, settings=settings, section=section
        )
    )


@router.put(
    "/{section}",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="修改一组采集/归档运行参数",
)
async def replace_collect_runtime_params(
    section: str,
    payload: RuntimeParamWriteIn,
    session: SessionDep,
    settings: SettingsDep,
    write: ManageDep,
) -> ApiResponse[list[RuntimeParamOut]]:
    """更新指定分组的运行参数。

    Args: section, payload, session, settings, write。
    """
    state = await runtime_param_face.write_section(
        session,
        settings=settings,
        section=section,
        payload=payload,
        caller=write.caller,
    )
    await write.plans.notify(reason=REASON_PARAMS_CHANGED)
    return ok(state, message="运行参数已更新")


@router.post(
    "/{section}:reset",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="恢复一组采集/归档运行参数的默认值",
)
async def reset_collect_runtime_params(
    section: str,
    session: SessionDep,
    settings: SettingsDep,
    write: ManageDep,
) -> ApiResponse[list[RuntimeParamOut]]:
    """将指定分组的运行参数恢复为默认值。

    Args: section, session, settings, write。
    """
    state = await runtime_param_face.reset_section(
        session,
        settings=settings,
        section=section,
        actor=str(write.caller.user_id),
    )
    await write.plans.notify(reason=REASON_PARAMS_CHANGED)
    return ok(state, message="运行参数已恢复默认")

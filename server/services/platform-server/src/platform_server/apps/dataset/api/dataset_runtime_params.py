"""提供台账采集运行参数的查询、修改与恢复默认接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dataset.catalog import DATASET_MANAGE, DATASET_VIEW
from platform_server.apps.dataset.deps import (
    get_container,
    get_session,
    require,
)
from platform_server.apps.runtime_params.services import (
    DATASET_SCOPE,
    RuntimeParamOut,
    RuntimeParamWriteIn,
    param_service,
)
from platform_server.container import Container
from platform_server.settings import API_PREFIX, Settings

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables/runtime-params",
    tags=["dataset-table"],
)


def get_settings(
    container: Annotated[Container, Depends(get_container)],
) -> Settings:
    """获取当前进程的配置对象。

    Args: container。
    """
    return container.settings


SessionDep = Annotated[AsyncSession, Depends(get_session)]
SettingsDep = Annotated[Settings, Depends(get_settings)]
ViewDep = Annotated[CallerContext, Depends(require(DATASET_VIEW))]
WriteDep = Annotated[CallerContext, Depends(require(DATASET_MANAGE))]


@router.get(
    "",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="台账采集运行参数目录与当前取值",
)
async def list_dataset_runtime_params(
    session: SessionDep,
    settings: SettingsDep,
    _viewer: ViewDep,
    section: str | None = None,
) -> ApiResponse[list[RuntimeParamOut]]:
    """查询台账采集运行参数目录及当前取值。

    Args: session, settings, _viewer, section。
    """
    return ok(
        await param_service.read_items(
            session, settings=settings, section=section, scope=DATASET_SCOPE
        )
    )


@router.put(
    "/{section}",
    response_model=ApiResponse[list[RuntimeParamOut]],
    summary="修改一组台账采集运行参数",
)
async def replace_dataset_runtime_params(
    section: str,
    payload: RuntimeParamWriteIn,
    session: SessionDep,
    settings: SettingsDep,
    writer: WriteDep,
) -> ApiResponse[list[RuntimeParamOut]]:
    """更新指定分组的台账采集运行参数。

    Args: section, payload, session, settings, writer。
    """
    param_service.require_in_scope(section, DATASET_SCOPE)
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
    summary="恢复一组台账采集运行参数的默认值",
)
async def reset_dataset_runtime_params(
    section: str,
    session: SessionDep,
    settings: SettingsDep,
    writer: WriteDep,
) -> ApiResponse[list[RuntimeParamOut]]:
    """将指定分组的台账采集运行参数恢复为默认值。

    Args: section, session, settings, writer。
    """
    param_service.require_in_scope(section, DATASET_SCOPE)
    state = await param_service.reset_section(
        session, settings=settings, section=section, actor=str(writer.user_id)
    )
    return ok(state, message="运行参数已恢复默认")

"""运行参数 HTTP 路由，提供参数目录读取、修改与恢复默认接口。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.runtime_params.catalog import (
    COLLECT_MANAGE,
    COLLECT_SCOPE,
    COLLECT_VIEW,
    DASHBOARD_EDIT,
    DASHBOARD_SCOPE,
    DASHBOARD_VIEW,
    DATASET_MANAGE,
    DATASET_SCOPE,
    DATASET_VIEW,
    MODULE_ROUTES,
)
from platform_server.apps.runtime_params.deps import (
    get_container,
    get_session,
    get_settings,
    require,
)
from platform_server.apps.runtime_params.schemas import (
    RuntimeParamOut,
    RuntimeParamWriteIn,
)
from platform_server.apps.runtime_params.services import param_service
from platform_server.container import Container
from platform_server.settings import API_PREFIX, Settings

REASON_PARAMS_CHANGED = "runtime_params_changed"  # 运行参数变更通知原因

SessionDep = Annotated[AsyncSession, Depends(get_session)]
SettingsDep = Annotated[Settings, Depends(get_settings)]
ContainerDep = Annotated[Container, Depends(get_container)]


@dataclass(frozen=True)
class ParamRouteSpec:
    """一组运行参数 HTTP 路由的声明配置。"""

    path: str
    scope: tuple[str, ...]
    view_code: str
    write_code: str
    tag: str = "runtime-param"
    read_summary: str = "读取业务运行参数"
    write_summary: str = "设置业务运行参数"
    reset_summary: str = "恢复业务运行参数默认值"
    write_message: str = "ok"
    reset_message: str = "ok"
    should_notify_collect_plan: bool = False


ROUTE_SPECS: tuple[ParamRouteSpec, ...] = (  # 平台全部运行参数路由声明列表
    ParamRouteSpec(
        path="runtime-params",
        scope=DASHBOARD_SCOPE,
        view_code=DASHBOARD_VIEW,
        write_code=DASHBOARD_EDIT,
        read_summary="运行参数目录与当前取值",
        write_summary="修改一组运行参数",
        reset_summary="恢复一组运行参数的默认值",
        write_message="运行参数已更新",
        reset_message="运行参数已恢复默认",
    ),
    ParamRouteSpec(
        path="collect-runtime-params",
        scope=COLLECT_SCOPE,
        view_code=COLLECT_VIEW,
        write_code=COLLECT_MANAGE,
        tag="collect-source",
        read_summary="采集/归档运行参数目录与当前取值",
        write_summary="修改一组采集/归档运行参数",
        reset_summary="恢复一组采集/归档运行参数的默认值",
        write_message="运行参数已更新",
        reset_message="运行参数已恢复默认",
        should_notify_collect_plan=True,
    ),
    ParamRouteSpec(
        path="dataset-tables/runtime-params",
        scope=DATASET_SCOPE,
        view_code=DATASET_VIEW,
        write_code=DATASET_MANAGE,
        tag="dataset-table",
        read_summary="台账采集运行参数目录与当前取值",
        write_summary="修改一组台账采集运行参数",
        reset_summary="恢复一组台账采集运行参数的默认值",
        write_message="运行参数已更新",
        reset_message="运行参数已恢复默认",
    ),
    *(
        ParamRouteSpec(
            path=path,
            scope=(name,),
            view_code=view,
            write_code=manage,
        )
        for name, (path, view, manage) in MODULE_ROUTES.items()
    ),
)


def _plan_notify(
    container: Container, *, should_notify: bool
) -> Callable[[], Awaitable[None]] | None:
    """在需要广播采集计划时构造提交后通知回调。

    Args: container, should_notify。
    """
    if not should_notify:
        return None

    async def notify() -> None:
        """向采集侧广播运行参数已变更事件。"""
        await container.plan_notifier.notify(reason=REASON_PARAMS_CHANGED)

    return notify


def _register_read(routes: APIRouter, spec: ParamRouteSpec) -> None:
    """向指定路由器注册运行参数查询接口。Args: routes, spec。"""

    @routes.get(
        "",
        response_model=ApiResponse[list[RuntimeParamOut]],
        summary=spec.read_summary,
    )
    async def read(
        session: SessionDep,
        settings: SettingsDep,
        _viewer: Annotated[CallerContext, Depends(require(spec.view_code))],
        section: str | None = None,
    ) -> ApiResponse[list[RuntimeParamOut]]:
        """列出当前作用域内的运行参数。

        Args: session, settings, _viewer, section。
        """
        state = await param_service.read_items(
            session, settings=settings, section=section, scope=spec.scope
        )
        return ok(state)


def _register_write(routes: APIRouter, spec: ParamRouteSpec) -> None:
    """向指定路由器注册运行参数更新接口。Args: routes, spec。"""

    @routes.put(
        "/{section}",
        response_model=ApiResponse[list[RuntimeParamOut]],
        summary=spec.write_summary,
    )
    async def write(
        section: str,
        payload: RuntimeParamWriteIn,
        session: SessionDep,
        settings: SettingsDep,
        writer: Annotated[CallerContext, Depends(require(spec.write_code))],
        container: ContainerDep,
    ) -> ApiResponse[list[RuntimeParamOut]]:
        """更新指定分组的运行参数覆盖值。

        Args: section, payload, session, settings, writer, container。
        """
        state = await param_service.write_section(
            session,
            settings=settings,
            section=section,
            payload=payload,
            caller=writer,
            scope=spec.scope,
            on_committed=_plan_notify(
                container, should_notify=spec.should_notify_collect_plan
            ),
        )
        return ok(state, message=spec.write_message)


def _register_reset(routes: APIRouter, spec: ParamRouteSpec) -> None:
    """向指定路由器注册运行参数重置接口。Args: routes, spec。"""

    @routes.post(
        "/{section}:reset",
        response_model=ApiResponse[list[RuntimeParamOut]],
        summary=spec.reset_summary,
    )
    async def reset(
        section: str,
        session: SessionDep,
        settings: SettingsDep,
        writer: Annotated[CallerContext, Depends(require(spec.write_code))],
        container: ContainerDep,
    ) -> ApiResponse[list[RuntimeParamOut]]:
        """恢复指定分组运行参数的默认值。

        Args: section, session, settings, writer, container。
        """
        state = await param_service.reset_section(
            session,
            settings=settings,
            section=section,
            actor=str(writer.user_id),
            scope=spec.scope,
            on_committed=_plan_notify(
                container, should_notify=spec.should_notify_collect_plan
            ),
        )
        return ok(state, message=spec.reset_message)


def section_router(spec: ParamRouteSpec) -> APIRouter:
    """按路由声明构造一组运行参数路由器。Args: spec。"""
    routes = APIRouter(prefix=f"{API_PREFIX}/{spec.path}", tags=[spec.tag])
    _register_read(routes, spec)
    _register_write(routes, spec)
    _register_reset(routes, spec)
    return routes

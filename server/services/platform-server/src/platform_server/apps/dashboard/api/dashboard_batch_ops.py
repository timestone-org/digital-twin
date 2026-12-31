"""提供批量绑点规划/提交（DT-06）与全屏数据质量报告（DT-12）HTTP 路由。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.catalog import DASHBOARD_EDIT
from platform_server.apps.dashboard.deps import (
    WriteContext,
    get_container,
    get_edit_context,
    get_session,
    get_validation_context,
    require,
)
from platform_server.apps.dashboard.schemas.batch_bindings import (
    BatchBindingApplyIn,
    BatchBindingApplyOut,
    BatchBindingPlanIn,
    BatchBindingPlanOut,
    DataQualityIn,
    DataQualityOut,
)
from platform_server.apps.dashboard.services import (
    batch_binding_service,
    data_quality_service,
)
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.container import Container
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
EditCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]
EditDep = Annotated[WriteContext, Depends(get_edit_context)]
ContextDep = Annotated[ValidationContext, Depends(get_validation_context)]


@router.post(
    "/{dashboard_id}:plan-bindings",
    response_model=ApiResponse[BatchBindingPlanOut],
    summary="批量绑点匹配与冲突预演",
)
async def plan_dashboard_bindings(
    dashboard_id: uuid.UUID,
    payload: BatchBindingPlanIn,
    session: SessionDep,
    context: ContextDep,
    _editor: EditCallerDep,
) -> ApiResponse[BatchBindingPlanOut]:
    """按稳定身份规划批量绑点或跨节点复制绑定，返回冲突与差异且不写入。

    Args: dashboard_id, payload, session, context, _editor。
    """
    return ok(
        await batch_binding_service.plan_batch_bindings(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            context=context,
        )
    )


@router.post(
    "/{dashboard_id}:apply-bindings",
    response_model=ApiResponse[BatchBindingApplyOut],
    summary="原子提交批量绑点",
)
async def apply_dashboard_bindings(
    dashboard_id: uuid.UUID,
    payload: BatchBindingApplyIn,
    session: SessionDep,
    write: EditDep,
) -> ApiResponse[BatchBindingApplyOut]:
    """按期望版本整批原子提交绑点，支持 `Idempotency-Key` 幂等控制。

    Args: dashboard_id, payload, session, write。
    """
    applied = await write.run_once(
        endpoint=f"apply_dashboard_bindings:{dashboard_id}",
        model=BatchBindingApplyOut,
        action=lambda: batch_binding_service.apply_batch_bindings(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            context=write.validation,
            caller_id=write.caller.user_id,
        ),
    )
    return ok(applied, message="批量绑点已提交")


@router.post(
    "/{dashboard_id}:data-quality",
    response_model=ApiResponse[DataQualityOut],
    summary="全屏数据质量与最终显示值对照",
)
async def inspect_dashboard_data_quality(
    dashboard_id: uuid.UUID,
    payload: DataQualityIn,
    session: SessionDep,
    container: ContainerDep,
    caller: EditCallerDep,
) -> ApiResponse[DataQualityOut]:
    """逐槽位报告数据来源、质量、变换、单位精度与最终显示文本，严守权限隔离。

    Args: dashboard_id, payload, session, container, caller。
    """
    return ok(
        await data_quality_service.inspect_data_quality(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            history_source=container.history,
            permissions=caller.permissions,
        )
    )

"""提供 P2 交互验证、实时运行态核验、3D 实体读写、快照对比与草稿桥接路由。"""

import uuid
from collections.abc import Awaitable
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.collect.services.state_source import (
    SourceStateSource,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.deps import (
    WriteGate,
    get_container,
    get_edit_gate,
    get_session,
    get_validation_context,
    require,
)
from platform_server.apps.dashboard.schemas.p2_runtime import (
    DraftBridgeOpenIn,
    DraftBridgeOut,
    DraftBridgeRevokeOut,
    DraftBridgeSyncIn,
    InteractionVerifyOut,
    LiveRuntimeIn,
    LiveRuntimeOut,
    SnapshotCompareIn,
    SnapshotCompareOut,
    VerifyInteractionsIn,
)
from platform_server.apps.dashboard.schemas.twin3d_ops import (
    Twin3dInspectIn,
    Twin3dInspectOut,
    Twin3dOpsIn,
    Twin3dOpsOut,
)
from platform_server.apps.dashboard.services import (
    draft_bridge_service,
    interaction_verify_service,
    live_runtime_service,
    snapshot_compare_service,
    twin3d_service,
)
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.container import Container
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
EditCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]
EditGateDep = Annotated[WriteGate, Depends(get_edit_gate)]
ContextDep = Annotated[ValidationContext, Depends(get_validation_context)]


@router.post(
    "/{dashboard_id}:verify-interactions",
    response_model=ApiResponse[InteractionVerifyOut],
    summary="隔离环境分步交互验证",
)
async def verify_dashboard_interactions(
    dashboard_id: uuid.UUID,
    payload: VerifyInteractionsIn,
    session: SessionDep,
    context: ContextDep,
    _viewer: ViewDep,
) -> ApiResponse[InteractionVerifyOut]:
    """在隔离环境下按步骤验证点击、弹窗、页签与跨屏跳转，拦截非只读操作。

    Args: dashboard_id, payload, session, context, _viewer。
    """
    return ok(
        await interaction_verify_service.verify_interactions(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            context=context,
        )
    )


@router.post(
    "/{dashboard_id}:live-runtime",
    response_model=ApiResponse[LiveRuntimeOut],
    summary="授权只读实时运行态检查",
)
async def inspect_dashboard_live_runtime(
    dashboard_id: uuid.UUID,
    payload: LiveRuntimeIn,
    session: SessionDep,
    container: ContainerDep,
    caller: ViewDep,
) -> ApiResponse[LiveRuntimeOut]:
    """独立于隔离预览读取真实实时通道首帧、刷新、质量与断线恢复状态。

    Args: dashboard_id, payload, session, container, caller。
    """
    return ok(
        await live_runtime_service.inspect_live_runtime(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            snapshots=container.snapshots,
            states=SourceStateSource(history=container.history),
            permissions=caller.permissions,
        )
    )


@router.post(
    "/{dashboard_id}:twin3d-inspect",
    response_model=ApiResponse[Twin3dInspectOut],
    summary="3D 孪生实体局部查询与语义诊断",
)
async def inspect_dashboard_twin3d(
    dashboard_id: uuid.UUID,
    payload: Twin3dInspectIn,
    session: SessionDep,
    _viewer: ViewDep,
) -> ApiResponse[Twin3dInspectOut]:
    """按配置节、文件夹或实体 ID 只读查询 3D 孪生结构、绑定槽与失效引用。

    Args: dashboard_id, payload, session, _viewer。
    """
    return ok(
        await twin3d_service.inspect_twin3d(
            session, dashboard_id=dashboard_id, payload=payload
        )
    )


@router.post(
    "/{dashboard_id}:twin3d-ops",
    response_model=ApiResponse[Twin3dOpsOut],
    summary="3D 孪生实体局部修改与绑定重排",
)
async def manage_dashboard_twin3d_ops(
    dashboard_id: uuid.UUID,
    payload: Twin3dOpsIn,
    session: SessionDep,
    write: EditGateDep,
) -> ApiResponse[Twin3dOpsOut]:
    """按 ID 局部增删改重排 3D 孪生实体并自动核验迁移 9 类受管绑定。

    Args: dashboard_id, payload, session, write。
    """

    def run_ops() -> Awaitable[Twin3dOpsOut]:
        """执行 3D 孪生实体局部修改业务调用。"""
        return twin3d_service.apply_twin3d_ops(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            caller_id=write.caller.user_id,
        )

    if payload.is_dry_run:
        return ok(await run_ops(), message="3D 实体局部操作已完成")
    outcome = await write.run_once(
        endpoint=f"twin3d_ops:{dashboard_id}:{payload.node_id}",
        model=Twin3dOpsOut,
        action=run_ops,
    )
    return ok(outcome, message="3D 实体局部操作已完成")


@router.post(
    "/{dashboard_id}/snapshots:compare",
    response_model=ApiResponse[SnapshotCompareOut],
    summary="历史快照语义差异对比",
)
async def compare_dashboard_snapshots(
    dashboard_id: uuid.UUID,
    payload: SnapshotCompareIn,
    session: SessionDep,
    _viewer: ViewDep,
) -> ApiResponse[SnapshotCompareOut]:
    """按稳定标识对比任意两版快照或快照与当前版本的布局、配置、绑定与联动差异。

    Args: dashboard_id, payload, session, _viewer。
    """
    return ok(
        await snapshot_compare_service.compare_snapshots(
            session, dashboard_id=dashboard_id, payload=payload
        )
    )


@router.post(
    "/{dashboard_id}/draft-bridge",
    response_model=ApiResponse[DraftBridgeOut],
    status_code=status.HTTP_201_CREATED,
    summary="显式授权开启当前标签页草稿桥接",
)
async def open_dashboard_draft_bridge(
    dashboard_id: uuid.UUID,
    payload: DraftBridgeOpenIn,
    session: SessionDep,
    container: ContainerDep,
    caller: EditCallerDep,
) -> ApiResponse[DraftBridgeOut]:
    """开启限定标签页与有效期的受控草稿桥接，不自动保存浏览器未提交修改。

    Args: dashboard_id, payload, session, container, caller。
    """
    opened = await draft_bridge_service.open_draft_bridge(
        session,
        container.cache,
        dashboard_id=dashboard_id,
        payload=payload,
        caller_id=caller.user_id,
    )
    return ok(opened, message="已开启受控草稿桥接")


@router.put(
    "/{dashboard_id}/draft-bridge/{bridge_id}",
    response_model=ApiResponse[DraftBridgeOut],
    summary="同步当前授权标签页草稿快照",
)
async def sync_dashboard_draft_bridge(
    dashboard_id: uuid.UUID,
    bridge_id: uuid.UUID,
    payload: DraftBridgeSyncIn,
    session: SessionDep,
    container: ContainerDep,
    caller: EditCallerDep,
) -> ApiResponse[DraftBridgeOut]:
    """仅允许原授权标签页同步草稿内容与撤销栈深度，切标签即返回冲突。

    Args: dashboard_id, bridge_id, payload, session, container, caller。
    """
    synced = await draft_bridge_service.sync_draft_bridge(
        session,
        container.cache,
        dashboard_id=dashboard_id,
        bridge_id=bridge_id,
        payload=payload,
        caller_id=caller.user_id,
    )
    return ok(synced, message="草稿桥接状态已同步")


@router.get(
    "/{dashboard_id}/draft-bridge/{bridge_id}",
    response_model=ApiResponse[DraftBridgeOut],
    summary="只读读取受控浏览器草稿桥接",
)
async def read_dashboard_draft_bridge(
    dashboard_id: uuid.UUID,
    bridge_id: uuid.UUID,
    session: SessionDep,
    container: ContainerDep,
    caller: ViewDep,
    tab_id: Annotated[str | None, Query(min_length=1, max_length=128)] = None,
) -> ApiResponse[DraftBridgeOut]:
    """按授权会话只读读取浏览器草稿并报告是否与数据库最新保存版本冲突。

    Args: dashboard_id, bridge_id, session, container, caller, tab_id。
    """
    return ok(
        await draft_bridge_service.read_draft_bridge(
            session,
            container.cache,
            dashboard_id=dashboard_id,
            bridge_id=bridge_id,
            caller_id=caller.user_id,
            expected_tab_id=tab_id,
        )
    )


@router.delete(
    "/{dashboard_id}/draft-bridge/{bridge_id}",
    response_model=ApiResponse[DraftBridgeRevokeOut],
    summary="撤销浏览器草稿桥接授权",
)
async def revoke_dashboard_draft_bridge(
    dashboard_id: uuid.UUID,
    bridge_id: uuid.UUID,
    session: SessionDep,
    container: ContainerDep,
    caller: EditCallerDep,
) -> ApiResponse[DraftBridgeRevokeOut]:
    """立即撤销指定草稿桥接会话授权并清除缓存中的草稿快照。

    Args: dashboard_id, bridge_id, session, container, caller。
    """
    revoked = await draft_bridge_service.revoke_draft_bridge(
        session,
        container.cache,
        dashboard_id=dashboard_id,
        bridge_id=bridge_id,
        caller_id=caller.user_id,
    )
    return ok(revoked, message="已撤销草稿桥接授权")

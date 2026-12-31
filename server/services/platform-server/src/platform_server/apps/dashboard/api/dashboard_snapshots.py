"""提供大屏历史版本快照、回滚与统一候选修改检查接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.apps.dashboard.deps import (
    WriteContext,
    WriteGate,
    get_edit_context,
    get_edit_gate,
    get_session,
    get_validation_context,
    require,
)
from platform_server.apps.dashboard.schemas.snapshot import (
    CandidateCheckIn,
    CandidateCheckOut,
    SnapshotCreateIn,
    SnapshotDetailOut,
    SnapshotListOut,
    SnapshotRestoreIn,
    SnapshotRestoreOut,
    SnapshotSummaryOut,
)
from platform_server.apps.dashboard.services import (
    candidate_check,
    snapshot_service,
)
from platform_server.apps.dashboard.services.validation import ValidationContext
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/dashboards", tags=["dashboard"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]
EditCallerDep = Annotated[CallerContext, Depends(require(DASHBOARD_EDIT))]
EditGateDep = Annotated[WriteGate, Depends(get_edit_gate)]
EditDep = Annotated[WriteContext, Depends(get_edit_context)]
ContextDep = Annotated[ValidationContext, Depends(get_validation_context)]


@router.get(
    "/{dashboard_id}/snapshots",
    response_model=ApiResponse[SnapshotListOut],
    summary="大屏历史快照列表",
)
async def list_dashboard_snapshots(
    dashboard_id: uuid.UUID,
    session: SessionDep,
    _viewer: ViewDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    cursor: uuid.UUID | None = None,
) -> ApiResponse[SnapshotListOut]:
    """按游标分页查询指定大屏的可恢复历史快照摘要列表。

    Args: dashboard_id, session, _viewer, limit, cursor。
    """
    return ok(
        await snapshot_service.list_snapshots(
            session, dashboard_id=dashboard_id, limit=limit, cursor=cursor
        )
    )


@router.get(
    "/{dashboard_id}/snapshots/{snapshot_id}",
    response_model=ApiResponse[SnapshotDetailOut],
    summary="大屏历史快照详情",
)
async def read_dashboard_snapshot(
    dashboard_id: uuid.UUID,
    snapshot_id: uuid.UUID,
    session: SessionDep,
    _viewer: ViewDep,
) -> ApiResponse[SnapshotDetailOut]:
    """读取单条大屏快照的完整可恢复文档（不含公开票据与凭据）。

    Args: dashboard_id, snapshot_id, session, _viewer。
    """
    return ok(
        await snapshot_service.get_snapshot(
            session, dashboard_id=dashboard_id, snapshot_id=snapshot_id
        )
    )


@router.post(
    "/{dashboard_id}/snapshots",
    response_model=ApiResponse[SnapshotSummaryOut],
    status_code=status.HTTP_201_CREATED,
    summary="手动创建大屏快照",
)
async def create_dashboard_snapshot(
    dashboard_id: uuid.UUID,
    payload: SnapshotCreateIn,
    session: SessionDep,
    write: EditGateDep,
) -> ApiResponse[SnapshotSummaryOut]:
    """为大屏当前已保存状态手动留存一条快照，支持 `Idempotency-Key`。

    Args: dashboard_id, payload, session, write。
    """
    created = await write.run_once(
        endpoint=f"create_dashboard_snapshot:{dashboard_id}",
        model=SnapshotSummaryOut,
        action=lambda: snapshot_service.create_manual_snapshot(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            caller_id=write.caller.user_id,
        ),
    )
    return ok(created, message="大屏快照已创建")


@router.post(
    "/{dashboard_id}/snapshots/{snapshot_id}:restore",
    response_model=ApiResponse[SnapshotRestoreOut],
    summary="从历史快照恢复大屏",
)
async def restore_dashboard_snapshot(
    dashboard_id: uuid.UUID,
    snapshot_id: uuid.UUID,
    payload: SnapshotRestoreIn,
    session: SessionDep,
    write: EditDep,
) -> ApiResponse[SnapshotRestoreOut]:
    """按期望版本从历史快照恢复大屏并生成新版本，支持 `Idempotency-Key`。

    Args: dashboard_id, snapshot_id, payload, session, write。
    """
    restored = await write.run_once(
        endpoint=f"restore_dashboard_snapshot:{dashboard_id}:{snapshot_id}",
        model=SnapshotRestoreOut,
        action=lambda: snapshot_service.restore_snapshot(
            session,
            dashboard_id=dashboard_id,
            snapshot_id=snapshot_id,
            payload=payload,
            context=write.validation,
            caller_id=write.caller.user_id,
        ),
    )
    return ok(restored, message="已从快照恢复大屏")


@router.post(
    "/{dashboard_id}:check-candidate",
    response_model=ApiResponse[CandidateCheckOut],
    summary="统一候选修改检查",
)
async def check_dashboard_candidate(
    dashboard_id: uuid.UUID,
    payload: CandidateCheckIn,
    session: SessionDep,
    context: ContextDep,
    _editor: EditCallerDep,
) -> ApiResponse[CandidateCheckOut]:
    """对大屏候选修改执行只读影响分析与全链路预检，不写入数据库。

    Args: dashboard_id, payload, session, context, _editor。
    """
    return ok(
        await candidate_check.check_candidate(
            session,
            dashboard_id=dashboard_id,
            payload=payload,
            context=context,
        )
    )

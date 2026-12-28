"""提供大屏可恢复版本快照的查询、手动创建与带版本保护的回滚服务。"""

from __future__ import annotations

import uuid
from copy import deepcopy
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import NotFound, ValidationFailed
from lib.logging import get_logger
from platform_server.apps.dashboard.crud.snapshot import snapshot_crud
from platform_server.apps.dashboard.models.snapshot import DashboardSnapshot
from platform_server.apps.dashboard.schemas import ReplaceLayoutIn
from platform_server.apps.dashboard.schemas.snapshot import (
    SnapshotCreateIn,
    SnapshotDetailOut,
    SnapshotListOut,
    SnapshotRestoreIn,
    SnapshotRestoreOut,
    SnapshotSourceAction,
    SnapshotSummaryOut,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    present_dashboard,
    require_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.layout_plan import build_plan
from platform_server.apps.dashboard.services.layout_service import (
    apply_layout_plan,
)
from platform_server.apps.dashboard.services.state import (
    load_state,
    record_snapshot,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_issues,
    raise_if_invalid,
)

_logger = get_logger("platform.dashboard.snapshot")
MAX_AUTO_SNAPSHOTS = 50  # 单张大屏自动快照最大保留条数
DEFAULT_LIST_LIMIT = 20  # 快照列表默认返回条数
MAX_LIST_LIMIT = 100  # 快照列表单次查询条数上限


def _to_summary(row: DashboardSnapshot) -> SnapshotSummaryOut:
    """将快照记录转换为列表摘要出参。Args: row。"""
    return SnapshotSummaryOut(
        id=row.id,
        dashboard_id=row.dashboard_id,
        row_version=row.row_version,
        schema_version=row.schema_version,
        source_action=cast(SnapshotSourceAction, row.source_action),
        label=row.label,
        created_by=row.created_by,
        node_count=row.node_count,
        binding_count=row.binding_count,
        created_at=row.created_at,
    )


def _to_detail(row: DashboardSnapshot) -> SnapshotDetailOut:
    """将快照记录转换为含完整恢复载荷的详情出参。Args: row。"""
    return SnapshotDetailOut(
        id=row.id,
        dashboard_id=row.dashboard_id,
        row_version=row.row_version,
        schema_version=row.schema_version,
        source_action=cast(SnapshotSourceAction, row.source_action),
        label=row.label,
        created_by=row.created_by,
        node_count=row.node_count,
        binding_count=row.binding_count,
        created_at=row.created_at,
        document_json=row.document_json,
    )


async def list_snapshots(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    limit: int = DEFAULT_LIST_LIMIT,
    cursor: uuid.UUID | None = None,
) -> SnapshotListOut:
    """按创建时间倒序游标分页列出指定大屏的历史快照。

    Args: session, dashboard_id, limit, cursor。
    """
    await require_dashboard(session, dashboard_id)
    clamped = max(1, min(limit, MAX_LIST_LIMIT))
    rows = await snapshot_crud.list_by_dashboard(
        session,
        dashboard_id=dashboard_id,
        limit=clamped + 1,
        before_id=cursor,
    )
    has_more = len(rows) > clamped
    page = rows[:clamped]
    return SnapshotListOut(
        items=[_to_summary(row) for row in page],
        next_cursor=page[-1].id if has_more and page else None,
        has_more=has_more,
    )


async def get_snapshot(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    snapshot_id: uuid.UUID,
) -> SnapshotDetailOut:
    """读取单条大屏快照的完整可恢复文档。

    Args: session, dashboard_id, snapshot_id。
    """
    await require_dashboard(session, dashboard_id)
    row = await snapshot_crud.get(
        session, dashboard_id=dashboard_id, snapshot_id=snapshot_id
    )
    if row is None:
        raise NotFound("大屏快照不存在")
    return _to_detail(row)


async def create_manual_snapshot(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: SnapshotCreateIn,
    caller_id: uuid.UUID | None,
) -> SnapshotSummaryOut:
    """为指定大屏当前已保存状态手动留存一条永久快照。

    Args: session, dashboard_id, payload, caller_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await load_state(session, dashboard.id)
    snapshot = record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="manual",
        label=payload.label,
        created_by=caller_id,
    )
    await session.flush()
    _logger.info(
        "dashboard_snapshot_created",
        "已手动创建大屏快照",
        dashboard_id=str(dashboard.id),
        snapshot_id=str(snapshot.id),
        row_version=snapshot.row_version,
    )
    return _to_summary(snapshot)


def _layout_from_snapshot(
    document: dict[str, Any], *, expected_version: int
) -> ReplaceLayoutIn:
    """从快照文档构造整树替换载荷并校验节点结构。

    Args: document, expected_version。
    """
    raw_nodes = document.get("nodes")
    if not isinstance(raw_nodes, list):
        raise ValidationFailed("快照文档缺少合法的 nodes 节点列表")
    raw_schema = document.get("schema_version")
    schema_version = (
        raw_schema
        if isinstance(raw_schema, int) and not isinstance(raw_schema, bool)
        else None
    )
    return ReplaceLayoutIn.model_validate(
        {
            "expected_version": expected_version,
            "schema_version": schema_version,
            "nodes": raw_nodes,
        }
    )


async def restore_snapshot(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    snapshot_id: uuid.UUID,
    payload: SnapshotRestoreIn,
    context: ValidationContext,
    caller_id: uuid.UUID | None,
) -> SnapshotRestoreOut:
    """按期望版本从历史快照原子恢复大屏并生成新版本，不触碰公开票据。

    Args: session, dashboard_id, snapshot_id, payload, context, caller_id。
    """
    dashboard = await locked_dashboard(session, dashboard_id)
    require_version(dashboard, payload.expected_version)
    snapshot = await snapshot_crud.get(
        session, dashboard_id=dashboard_id, snapshot_id=snapshot_id
    )
    if snapshot is None:
        raise NotFound("大屏快照不存在")
    current_state = await load_state(session, dashboard.id)
    document = deepcopy(snapshot.document_json)
    layout_payload = _layout_from_snapshot(
        document, expected_version=dashboard.row_version
    )
    plan = build_plan(layout_payload)
    raise_if_invalid(
        await collect_issues(
            nodes=plan.node_drafts(),
            bindings=plan.binding_drafts(current_state),
            context=context,
            session=session,
        )
    )
    pre_restore = record_snapshot(
        session,
        dashboard=dashboard,
        state=current_state,
        source_action="pre_restore",
        label=payload.label or f"恢复自版本 {snapshot.row_version} 前自动备份",
        created_by=caller_id,
    )
    if isinstance(document.get("name"), str) and document["name"].strip():
        dashboard.name = document["name"]
    if "description" in document:
        raw_desc = document["description"]
        dashboard.description = raw_desc if isinstance(raw_desc, str) else None
    if isinstance(document.get("design_width"), int):
        dashboard.design_width = document["design_width"]
    if isinstance(document.get("design_height"), int):
        dashboard.design_height = document["design_height"]
    if isinstance(document.get("theme_json"), dict):
        dashboard.theme_json = deepcopy(document["theme_json"])
    if isinstance(document.get("chrome_json"), dict):
        dashboard.chrome_json = deepcopy(document["chrome_json"])
    if layout_payload.schema_version is not None:
        dashboard.schema_version = layout_payload.schema_version
    await apply_layout_plan(
        session, dashboard=dashboard, state=current_state, plan=plan
    )
    bump_version(dashboard)
    await session.flush()
    await snapshot_crud.prune_auto_snapshots(
        session, dashboard_id=dashboard.id, keep=MAX_AUTO_SNAPSHOTS
    )
    _logger.info(
        "dashboard_snapshot_restored",
        "已从历史快照恢复大屏",
        dashboard_id=str(dashboard.id),
        snapshot_id=str(snapshot.id),
        pre_restore_snapshot_id=str(pre_restore.id),
        saved_version=dashboard.row_version,
    )
    return SnapshotRestoreOut(
        restored_from_snapshot_id=snapshot.id,
        restored_from_version=snapshot.row_version,
        pre_restore_snapshot_id=pre_restore.id,
        saved_version=dashboard.row_version,
        dashboard=await present_dashboard(session, dashboard),
    )

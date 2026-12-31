"""提供大屏元数据的查询、增删改与完整性自检服务。"""

import uuid
from collections.abc import Awaitable, Callable

from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import DbErrorKind, classify_db_error, dialect_name_of
from lib.errors import FieldError, ValidationFailed
from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.dashboard.crud import dashboard_crud
from platform_server.apps.dashboard.crud.dashboard import (
    DEFAULT_ORDER,
    SORTABLE,
)
from platform_server.apps.dashboard.crud.thumbnail import thumbnail_crud
from platform_server.apps.dashboard.errors import (
    LOCK_WAIT_EXPIRED,
    DashboardNotFound,
    VersionConflict,
)
from platform_server.apps.dashboard.models import Dashboard
from platform_server.apps.dashboard.schemas import (
    DashboardCreateIn,
    DashboardOut,
    DashboardSummaryOut,
    DashboardUpdateIn,
    LayoutIssueOut,
    ValidationReportOut,
)
from platform_server.apps.dashboard.services.changes import given_changes
from platform_server.apps.dashboard.services.presenters import (
    to_dashboard_out,
    to_dashboard_summary_out,
    to_node_out,
)
from platform_server.apps.dashboard.services.project_service import (
    require_project,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    binding_drafts,
    load_state,
    node_drafts,
    record_snapshot,
)
from platform_server.apps.dashboard.services.validation import (
    ValidationContext,
    collect_issues,
)

_logger = get_logger("platform.dashboard.dashboard")


async def list_dashboards(
    session: AsyncSession,
    *,
    project_id: uuid.UUID | None,
    keyword: str | None,
    page: PageParams,
    sort: str | None,
) -> Page[DashboardSummaryOut]:
    """分页查询大屏摘要列表。

    Args: session, project_id, keyword, page, sort。
    """
    statement = dashboard_crud.order_by_whitelist(
        dashboard_crud.build_query(project_id=project_id, keyword=keyword),
        sort=sort,
        allowed=dict(SORTABLE),
        default=DEFAULT_ORDER,
    )
    rows, total = await dashboard_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    ids = frozenset(row.id for row in rows)
    counts = await dashboard_crud.node_counts(session, ids)
    pictured = await thumbnail_crud.pictured(session, ids)
    return Page[DashboardSummaryOut](
        items=[
            to_dashboard_summary_out(
                row,
                node_count=counts.get(row.id, 0),
                has_thumbnail=row.id in pictured,
            )
            for row in rows
        ],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_dashboard(
    session: AsyncSession, dashboard_id: uuid.UUID
) -> DashboardOut:
    """加载指定大屏的完整数据与节点树。

    Args: session, dashboard_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    return await present_dashboard(session, dashboard)


async def create_dashboard(
    session: AsyncSession, *, payload: DashboardCreateIn
) -> DashboardOut:
    """在指定项目下创建大屏。

    Args: session, payload。
    """
    project = await require_project(
        session, payload.project_id, lock="key_share"
    )
    dashboard = Dashboard(
        project_id=project.id,
        name=payload.name,
        description=payload.description,
        design_width=payload.design_width,
        design_height=payload.design_height,
        theme_json=payload.theme_json,
        chrome_json=payload.chrome_json,
    )
    dashboard_crud.add(session, dashboard)
    await session.flush()
    _logger.info(
        "dashboard_created", "大屏已创建", dashboard_id=str(dashboard.id)
    )
    return to_dashboard_out(dashboard, nodes=[])


async def update_dashboard(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    payload: DashboardUpdateIn,
) -> DashboardOut:
    """更新大屏元数据并推进版本号。

    Args: session, dashboard_id, payload。
    """
    dashboard = await locked_dashboard(session, dashboard_id)
    if payload.expected_version is not None:
        require_version(dashboard, payload.expected_version)
    state = await load_state(session, dashboard.id)
    record_snapshot(
        session,
        dashboard=dashboard,
        state=state,
        source_action="pre_update",
    )
    changes = given_changes(payload)
    changes.pop("expected_version", None)
    dashboard_crud.apply_changes(dashboard, changes)
    bump_version(dashboard)
    await session.flush()
    _logger.info(
        "dashboard_updated", "大屏已更新", dashboard_id=str(dashboard.id)
    )
    return present_loaded_dashboard(dashboard, state)


async def delete_dashboard(
    session: AsyncSession, *, dashboard_id: uuid.UUID
) -> None:
    """删除指定大屏及其关联数据。

    Args: session, dashboard_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    _logger.info(
        "dashboard_deleted", "大屏已删除", dashboard_id=str(dashboard.id)
    )
    await dashboard_crud.delete(session, dashboard)


async def validate_dashboard(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    context: ValidationContext,
) -> ValidationReportOut:
    """校验指定大屏当前状态的节点与绑定完整性。

    Args: session, dashboard_id, context。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    state = await load_state(session, dashboard.id)
    issues = await collect_issues(
        nodes=node_drafts(state.nodes),
        bindings=binding_drafts(state.bindings),
        context=context,
    )
    return ValidationReportOut(
        dashboard_id=dashboard.id,
        is_valid=not issues,
        issues=[
            LayoutIssueOut(
                field=issue.field, code=issue.code, message=issue.message
            )
            for issue in issues
        ],
    )


async def require_dashboard(
    session: AsyncSession, dashboard_id: uuid.UUID
) -> Dashboard:
    """按标识获取大屏，不存在时抛出未找到错误。

    Args: session, dashboard_id。
    """
    dashboard = await dashboard_crud.get(session, dashboard_id)
    if dashboard is None:
        raise DashboardNotFound("大屏不存在")
    return dashboard


async def run_locked_query[RowT](
    session: AsyncSession,
    query: Callable[[], Awaitable[RowT]],
    *,
    conflict_message: str,
) -> RowT:
    """执行行锁查询并将锁等待或语句超时统一映射为版本冲突。

    Args: session, query, conflict_message。
    """
    try:
        return await query()
    except DBAPIError as error:
        classified = classify_db_error(
            error, dialect_name=dialect_name_of(session)
        )
        is_lock_expired = (
            classified.kind
            in {DbErrorKind.LOCK_TIMEOUT, DbErrorKind.STATEMENT_TIMEOUT}
            or getattr(error.orig, "sqlstate", None) in LOCK_WAIT_EXPIRED
        )
        if not is_lock_expired:
            raise
        raise VersionConflict(conflict_message) from error


async def locked_dashboard(
    session: AsyncSession, dashboard_id: uuid.UUID
) -> Dashboard:
    """获取大屏并在事务内加锁，冲突或超时时抛出版本冲突。

    Args: session, dashboard_id。
    """
    dashboard = await run_locked_query(
        session,
        lambda: dashboard_crud.get_locked(session, dashboard_id),
        conflict_message="大屏正被其他人保存，请稍后重新加载再试",
    )
    if dashboard is None:
        raise DashboardNotFound("大屏不存在")
    return dashboard


def require_version(dashboard: Dashboard, expected_version: int) -> None:
    """校验大屏当前版本号是否与期望值一致。

    Args: dashboard, expected_version。
    """
    if dashboard.row_version != expected_version:
        raise VersionConflict("大屏已被其他人改过，请重新加载后再保存")


def require_expected_version(
    dashboard: Dashboard, expected_version: int | None
) -> None:
    """要求非预演写操作显式提供期望版本号并与当前版本一致。

    Args: dashboard, expected_version。
    """
    if expected_version is None:
        raise ValidationFailed(
            "非预演写操作必须提供 expected_version",
            details=(
                FieldError(
                    field="expected_version",
                    code="expected_version_required",
                    message="非预演写操作必须提供 expected_version",
                ),
            ),
        )
    require_version(dashboard, expected_version)


def bump_version(dashboard: Dashboard) -> None:
    """将大屏行版本号递增。

    Args: dashboard。
    """
    dashboard.row_version += 1


def present_loaded_dashboard(
    dashboard: Dashboard, state: DashboardState
) -> DashboardOut:
    """将已加载的大屏及其节点绑定状态组装为对外响应。

    Args: dashboard, state。
    """
    return to_dashboard_out(
        dashboard,
        nodes=[
            to_node_out(node, bindings=state.bindings_of(node.id))
            for node in state.nodes
        ],
    )


async def present_dashboard(
    session: AsyncSession, dashboard: Dashboard
) -> DashboardOut:
    """组装大屏及其节点绑定的对外响应。

    Args: session, dashboard。
    """
    state = await load_state(session, dashboard.id)
    return present_loaded_dashboard(dashboard, state)

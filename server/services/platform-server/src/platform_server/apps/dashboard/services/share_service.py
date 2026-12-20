"""提供大屏发布、撤回公开与匿名按令牌读取功能。"""

import secrets
import uuid
from collections.abc import Mapping, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.dashboard.crud import dashboard_crud
from platform_server.apps.dashboard.errors import DashboardNotPublished
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
)
from platform_server.apps.dashboard.schemas.share import (
    DashboardPublicationStateOut,
    DashboardShareOut,
    PublicBindingOut,
    PublicDashboardOut,
    PublicNodeOut,
    UnpublishedJumpTargetOut,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    require_dashboard,
)
from platform_server.apps.dashboard.services.public_interactions import (
    navigate_target_ids,
    public_chrome,
)
from platform_server.apps.dashboard.services.state import load_state

_logger = get_logger("platform.dashboard.share")

TOKEN_BYTES = 32  # 公开令牌随机字节数
MAX_TOKEN_CHARS = 128  # 公开令牌长度上限


def new_public_token() -> str:
    """生成新的公开访问令牌。"""
    return secrets.token_urlsafe(TOKEN_BYTES)


def is_wellformed_token(public_token: str) -> bool:
    """校验公开令牌是否非空且未超长度上限。

    Args: public_token。
    """
    return bool(public_token) and len(public_token) <= MAX_TOKEN_CHARS


async def publish_dashboard(
    session: AsyncSession, *, dashboard_id: uuid.UUID
) -> DashboardShareOut:
    """发布大屏并生成新的公开令牌。

    Args: session, dashboard_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    dashboard.is_public = True
    dashboard.public_token = new_public_token()
    await session.flush()
    _logger.info(
        "dashboard_published",
        "大屏已发布",
        dashboard_id=str(dashboard.id),
        project_id=str(dashboard.project_id),
    )
    return to_share_out(dashboard)


async def get_publication(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    can_view_targets: bool,
) -> DashboardPublicationStateOut:
    """查询大屏当前的发布状态与公开令牌。

    Args: session, dashboard_id, can_view_targets。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    targets: set[uuid.UUID] = (
        navigate_target_ids(dashboard.chrome_json) - {dashboard_id}
        if can_view_targets
        else set()
    )
    rows = await dashboard_crud.unpublished_targets(session, targets)
    return DashboardPublicationStateOut(
        dashboard_id=dashboard.id,
        is_public=dashboard.is_public,
        public_token=dashboard.public_token,
        updated_at=dashboard.updated_at,
        unpublished_targets=[
            UnpublishedJumpTargetOut(
                dashboard_id=target_id, name=name, project_name=project_name
            )
            for target_id, name, project_name in rows
        ],
    )


async def unpublish_dashboard(
    session: AsyncSession, *, dashboard_id: uuid.UUID
) -> DashboardShareOut:
    """撤回大屏公开状态并清除公开令牌。

    Args: session, dashboard_id。
    """
    dashboard = await require_dashboard(session, dashboard_id)
    dashboard.is_public = False
    dashboard.public_token = None
    await session.flush()
    _logger.info(
        "dashboard_unpublished",
        "大屏已取消发布",
        dashboard_id=str(dashboard.id),
        project_id=str(dashboard.project_id),
    )
    return to_share_out(dashboard)


async def get_public_dashboard(
    session: AsyncSession, *, public_token: str
) -> PublicDashboardOut:
    """按公开令牌获取已发布大屏的对外数据。

    Args: session, public_token。
    """
    dashboard = await find_by_public_token(session, public_token)
    if dashboard is None:
        raise DashboardNotPublished("公开链接无效或已被撤回")
    state = await load_state(session, dashboard.id)
    return to_public_dashboard_out(
        dashboard,
        nodes=[
            to_public_node_out(node, bindings=state.bindings_of(node.id))
            for node in state.nodes
        ],
        tokens=await public_tokens_of(
            session, navigate_target_ids(dashboard.chrome_json)
        ),
    )


async def find_by_public_token(
    session: AsyncSession, public_token: str
) -> Dashboard | None:
    """按公开令牌查询当前处于公开状态的大屏。

    Args: session, public_token。
    """
    if not is_wellformed_token(public_token):
        return None
    rows = await session.execute(
        select(Dashboard).where(
            Dashboard.is_public.is_(True),
            Dashboard.public_token == public_token,
        )
    )
    return rows.scalars().one_or_none()


async def public_tokens_of(
    session: AsyncSession, dashboard_ids: set[uuid.UUID]
) -> dict[uuid.UUID, str]:
    """查询指定大屏集合中处于公开状态的大屏及其公开令牌。

    Args: session, dashboard_ids。
    """
    if not dashboard_ids:
        return {}
    rows = await session.execute(
        select(Dashboard.id, Dashboard.public_token).where(
            Dashboard.id.in_(sorted(dashboard_ids)),
            Dashboard.is_public.is_(True),
            Dashboard.public_token.is_not(None),
        )
    )
    return {
        row.id: row.public_token
        for row in rows.all()
        if row.public_token is not None
    }


def to_share_out(dashboard: Dashboard) -> DashboardShareOut:
    """将大屏发布状态转换为对外响应对象。

    Args: dashboard。
    """
    return DashboardShareOut(
        dashboard_id=dashboard.id,
        is_public=dashboard.is_public,
        public_token=dashboard.public_token,
        updated_at=dashboard.updated_at,
    )


def to_public_binding_out(binding: DashboardBinding) -> PublicBindingOut:
    """将节点绑定转换为公开响应对象。

    Args: binding。
    """
    return PublicBindingOut.model_validate(binding)


def to_public_node_out(
    node: DashboardNode, *, bindings: Sequence[DashboardBinding]
) -> PublicNodeOut:
    """将大屏节点及其绑定转换为公开响应对象。

    Args: node, bindings。
    """
    return PublicNodeOut(
        id=node.id,
        parent_id=node.parent_id,
        client_key=node.client_key,
        module_type=node.module_type,
        x_px=node.x_px,
        y_px=node.y_px,
        width_px=node.width_px,
        height_px=node.height_px,
        z_index=node.z_index,
        is_visible=node.is_visible,
        config_json=node.config_json,
        bindings=[to_public_binding_out(item) for item in bindings],
    )


def to_public_dashboard_out(
    dashboard: Dashboard,
    *,
    nodes: Sequence[PublicNodeOut],
    tokens: Mapping[uuid.UUID, str] | None = None,
) -> PublicDashboardOut:
    """将大屏及公开节点集合转换为公开响应对象。

    Args: dashboard, nodes, tokens。
    """
    return PublicDashboardOut(
        name=dashboard.name,
        description=dashboard.description,
        design_width=dashboard.design_width,
        design_height=dashboard.design_height,
        schema_version=dashboard.schema_version,
        theme_json=dashboard.theme_json,
        chrome_json=public_chrome(dashboard.chrome_json, tokens=tokens or {}),
        updated_at=dashboard.updated_at,
        nodes=list(nodes),
    )

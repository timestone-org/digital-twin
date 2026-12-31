"""提供 2D 孪生节点校验、读写模式加载与快照落库的共享内部辅助能力。"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from copy import deepcopy
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import ValidationFailed
from platform_server.apps.dashboard.crud import node_crud
from platform_server.apps.dashboard.models import Dashboard, DashboardNode
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_dashboard,
    require_expected_version,
)
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    load_state,
    record_snapshot,
)

__all__ = [
    "LoadedTwin2dTarget",
    "Twin2dSceneErrors",
    "load_twin2d_target",
    "persist_twin2d_scene",
    "validate_twin2d_node",
]


@dataclass(frozen=True)
class Twin2dSceneErrors:
    """描述不同 2D 业务入口在节点与配置校验失败时的错误工厂与文案。"""

    fail: Callable[[str, str, str], ValidationFailed]
    unsupported_module_message: str
    missing_twin2d_message: str


@dataclass(frozen=True)
class LoadedTwin2dTarget:
    """封装已校验通过的 2D 孪生目标大屏、状态、节点与配置副本。"""

    dashboard: Dashboard
    state: DashboardState | None
    node: DashboardNode
    previous_config: dict[str, Any]
    next_config: dict[str, Any]


def validate_twin2d_node(
    node: DashboardNode | None,
    *,
    errors: Twin2dSceneErrors,
) -> tuple[DashboardNode, dict[str, Any], dict[str, Any]]:
    """校验目标 2D 孪生节点并返回原配置与可编辑深拷贝。

    Args: node, errors。
    """
    if node is None:
        raise errors.fail(
            "node_id", "unknown_node_id", "目标节点不在当前大屏内"
        )
    if node.module_type != "twin-2d-view":
        raise errors.fail(
            "node_id",
            "unsupported_module",
            errors.unsupported_module_message,
        )
    previous_config = node.config_json or {}
    next_config = deepcopy(previous_config)
    if not isinstance(next_config.get("twin2d"), dict):
        raise errors.fail(
            "node_id", "missing_twin2d", errors.missing_twin2d_message
        )
    return node, previous_config, next_config


async def load_twin2d_target(
    session: AsyncSession,
    *,
    dashboard_id: uuid.UUID,
    node_id: uuid.UUID,
    expected_version: int | None,
    is_read_only: bool,
    errors: Twin2dSceneErrors,
) -> LoadedTwin2dTarget:
    """按只读或加锁写模式加载并校验 2D 孪生操作所需的大屏与节点配置。

    Args: session, dashboard_id, node_id, expected_version, is_read_only,
        errors。
    """
    if is_read_only:
        dashboard = await require_dashboard(session, dashboard_id)
        raw_node = await node_crud.get_in_dashboard(
            session, dashboard.id, node_id
        )
        node, previous_config, next_config = validate_twin2d_node(
            raw_node, errors=errors
        )
        return LoadedTwin2dTarget(
            dashboard=dashboard,
            state=None,
            node=node,
            previous_config=previous_config,
            next_config=next_config,
        )
    dashboard = await locked_dashboard(session, dashboard_id)
    require_expected_version(dashboard, expected_version)
    state = await load_state(session, dashboard.id)
    raw_node = next((item for item in state.nodes if item.id == node_id), None)
    node, previous_config, next_config = validate_twin2d_node(
        raw_node, errors=errors
    )
    return LoadedTwin2dTarget(
        dashboard=dashboard,
        state=state,
        node=node,
        previous_config=previous_config,
        next_config=next_config,
    )


async def persist_twin2d_scene(
    session: AsyncSession,
    *,
    target: LoadedTwin2dTarget,
    state: DashboardState,
    label: str,
    caller_id: uuid.UUID | None,
    after_update: Callable[[], Awaitable[None]] | None = None,
) -> int:
    """持久化 2D 节点配置变更，先记录前序快照再写回配置并递增版本。

    Args: session, target, state, label, caller_id, after_update。
    """
    record_snapshot(
        session,
        dashboard=target.dashboard,
        state=state,
        source_action="pre_edit",
        label=label,
        created_by=caller_id,
    )
    target.node.config_json = target.next_config
    flag_modified(target.node, "config_json")
    if after_update is not None:
        await after_update()
    bump_version(target.dashboard)
    await session.flush()
    return target.dashboard.row_version

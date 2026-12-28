"""提供大屏节点与绑定状态的读取及校验对象构造功能。"""

import uuid
from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.crud.snapshot import snapshot_crud
from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardSnapshot,
)
from platform_server.apps.dashboard.services.drafts import (
    BindingDraft,
    NodeDraft,
    binding_draft_of,
    node_draft_of,
)


@dataclass(frozen=True)
class DashboardState:
    """表示大屏当前的节点与绑定集合。"""

    nodes: list[DashboardNode]
    bindings: list[DashboardBinding]

    def bindings_of(self, node_id: uuid.UUID) -> list[DashboardBinding]:
        """获取指定节点对应的绑定列表。

        Args: node_id。
        """
        return [item for item in self.bindings if item.node_id == node_id]


async def load_state(
    session: AsyncSession, dashboard_id: uuid.UUID
) -> DashboardState:
    """加载指定大屏的全部节点与绑定。

    Args: session, dashboard_id。
    """
    nodes = await node_crud.list_by_dashboard(session, dashboard_id)
    bindings = await binding_crud.list_by_nodes(
        session, [node.id for node in nodes]
    )
    return DashboardState(nodes=nodes, bindings=bindings)


def existing_node_path(node_id: uuid.UUID) -> str:
    """生成已保存节点在校验错误中的字段路径。

    Args: node_id。
    """
    return f"nodes[{node_id}]"


def existing_binding_path(binding_id: uuid.UUID) -> str:
    """生成已保存绑定在校验错误中的字段路径。

    Args: binding_id。
    """
    return f"bindings[{binding_id}]"


def node_drafts(
    nodes: Sequence[DashboardNode], *, replaced: NodeDraft | None = None
) -> list[NodeDraft]:
    """将节点集合转换为校验草稿，并支持替换指定节点。

    Args: nodes, replaced。
    """
    drafts = [
        node_draft_of(node, field_path=existing_node_path(node.id))
        for node in nodes
        if replaced is None or node.id != replaced.node_id
    ]
    if replaced is not None:
        drafts.append(replaced)
    return drafts


def binding_drafts(
    bindings: Sequence[DashboardBinding],
    *,
    replaced: BindingDraft | None = None,
    dropped_id: uuid.UUID | None = None,
    should_check_compute_details: bool = False,
) -> list[BindingDraft]:
    """将绑定集合转换为校验草稿，并支持替换或排除指定绑定。

    Args: bindings, replaced, dropped_id, should_check_compute_details。
    """
    drafts = [
        binding_draft_of(
            item,
            field_path=existing_binding_path(item.id),
            should_check_compute_details=should_check_compute_details,
        )
        for item in bindings
        if item.id != dropped_id
    ]
    if replaced is not None:
        drafts.append(replaced)
    return drafts


_SENSITIVE_SNAPSHOT_KEYS = frozenset(  # 快照中严禁落库的敏感凭据字段名
    {
        "public_token",
        "is_public",
        "password",
        "secret_key",
        "api_key",
        "access_key",
        "bearer_token",
        "credential",
    }
)


def _strip_sensitive_keys(value: object) -> Any:
    """递归移除快照载荷中可能混入的敏感凭据键。Args: value。"""
    if isinstance(value, dict):
        typed = cast(dict[object, object], value)
        return {
            key: _strip_sensitive_keys(item)
            for key, item in typed.items()
            if str(key).lower() not in _SENSITIVE_SNAPSHOT_KEYS
        }
    if isinstance(value, list):
        return [
            _strip_sensitive_keys(item) for item in cast(list[object], value)
        ]
    return deepcopy(value)


def build_snapshot_document(
    dashboard: Dashboard, state: DashboardState
) -> dict[str, Any]:
    """序列化大屏可恢复文档，排除公开票据及任何敏感凭据字段。

    Args: dashboard, state。
    """
    nodes_payload: list[dict[str, Any]] = []
    for node in state.nodes:
        node_bindings = [
            {
                "id": str(binding.id),
                "field_key": binding.field_key,
                "source_kind": binding.source_kind,
                "node_key": binding.node_key,
                "static_value_json": _strip_sensitive_keys(
                    binding.static_value_json
                ),
                "compute_json": _strip_sensitive_keys(binding.compute_json),
                "detail_json": _strip_sensitive_keys(binding.detail_json),
                "transform_json": _strip_sensitive_keys(binding.transform_json),
            }
            for binding in state.bindings_of(node.id)
        ]
        nodes_payload.append(
            {
                "id": str(node.id),
                "parent_id": (
                    str(node.parent_id) if node.parent_id is not None else None
                ),
                "client_key": node.client_key,
                "module_type": node.module_type,
                "x_px": node.x_px,
                "y_px": node.y_px,
                "width_px": node.width_px,
                "height_px": node.height_px,
                "z_index": node.z_index,
                "is_visible": node.is_visible,
                "config_json": _strip_sensitive_keys(node.config_json or {}),
                "bindings": node_bindings,
            }
        )
    return {
        "name": dashboard.name,
        "description": dashboard.description,
        "design_width": dashboard.design_width or 1920,
        "design_height": dashboard.design_height or 1080,
        "schema_version": dashboard.schema_version or 1,
        "theme_json": _strip_sensitive_keys(dashboard.theme_json or {}),
        "chrome_json": _strip_sensitive_keys(dashboard.chrome_json or {}),
        "nodes": nodes_payload,
    }


def record_snapshot(
    session: AsyncSession,
    *,
    dashboard: Dashboard,
    state: DashboardState,
    source_action: str,
    label: str | None = None,
    created_by: uuid.UUID | None = None,
    document: dict[str, Any] | None = None,
) -> DashboardSnapshot:
    """将指定大屏状态封装为版本快照并注册到当前数据库事务。

    Args: session, dashboard, state, source_action, label, created_by,
        document。
    """
    payload = (
        build_snapshot_document(dashboard, state)
        if document is None
        else document
    )
    now = datetime.now(UTC)
    snapshot = DashboardSnapshot(
        id=uuid7(),
        dashboard_id=dashboard.id,
        row_version=dashboard.row_version or 1,
        schema_version=dashboard.schema_version or 1,
        source_action=source_action,
        label=label,
        created_by=created_by,
        node_count=len(state.nodes),
        binding_count=len(state.bindings),
        document_json=payload,
        created_at=now,
        updated_at=now,
    )
    return snapshot_crud.add(session, snapshot)

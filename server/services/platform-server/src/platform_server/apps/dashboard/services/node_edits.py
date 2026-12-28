"""提供大屏节点局部批量修改及命令回执查询能力。"""

import hashlib
import json
from dataclasses import dataclass
from typing import cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from lib.errors import Conflict, FieldError, NotFound
from platform_server.apps.dashboard.crud import binding_crud
from platform_server.apps.dashboard.crud.edit_receipts import (
    edit_targets,
    find_receipt,
)
from platform_server.apps.dashboard.errors import NodeNotFound
from platform_server.apps.dashboard.models import (
    DashboardBinding,
    DashboardNode,
    EditReceipt,
)
from platform_server.apps.dashboard.schemas.node_edits import (
    EditBatch,
    EditReceiptOut,
    NodeEdit,
)
from platform_server.apps.dashboard.services.binding_remap import (
    apply_db_binding_remap,
    plan_binding_remap,
    snapshots_from_models,
    supports_binding_remap,
)
from platform_server.apps.dashboard.services.dashboard_service import (
    bump_version,
    locked_dashboard,
    require_version,
)
from platform_server.apps.dashboard.services.edit_values import (
    apply_config_edit,
)
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.apps.dashboard.services.state import (
    DashboardState,
    build_snapshot_document,
    load_state,
    record_snapshot,
)

__all__ = [
    "EditBatch",
    "EditIdentity",
    "NodeEdit",
    "apply_edits",
    "read_receipt",
]

_GEOMETRY = {  # 几何属性与节点字段映射
    "x": "x_px",
    "y": "y_px",
    "w": "width_px",
    "h": "height_px",
    "z_index": "z_index",
    "is_visible": "is_visible",
}


@dataclass(frozen=True)
class EditIdentity:
    """标识单次大屏节点编辑命令的归属信息。"""

    dashboard: UUID
    caller: UUID
    command: UUID


def _out(row: EditReceipt, *, is_replay: bool) -> EditReceiptOut:
    """将编辑回执记录转换为对外响应模型。

    Args: row, is_replay。
    """
    return EditReceiptOut(
        command_id=row.command_id,
        dashboard_id=row.dashboard_id,
        base_version=row.base_version,
        saved_version=row.saved_version,
        node_ids=row.node_ids,
        digest=row.digest,
        is_replay=is_replay,
    )


async def read_receipt(
    session: AsyncSession, identity: EditIdentity
) -> EditReceiptOut:
    """按命令标识查询已提交的大屏编辑回执。

    Args: session, identity。
    """
    row = await find_receipt(
        session, identity.dashboard, identity.caller, identity.command
    )
    if row is None:
        raise NotFound("该账号在此大屏尚无此命令的已提交回执")
    return _out(row, is_replay=True)


async def apply_edits(
    session: AsyncSession,
    identity: EditIdentity,
    batch: EditBatch,
    catalog: ModuleCatalog,
) -> EditReceiptOut:
    """校验并应用大屏节点局部批量修改，返回编辑回执。

    Args: session, identity, batch, catalog。
    """
    dashboard = await locked_dashboard(session, identity.dashboard)
    digest = hashlib.sha256(
        json.dumps(
            batch.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
        ).encode()
    ).hexdigest()
    previous = await find_receipt(
        session, identity.dashboard, identity.caller, identity.command
    )
    if previous is not None:
        if previous.digest != digest:
            raise Conflict(
                "此幂等键已用于其他参数",
                details=(
                    FieldError(
                        field="idempotency_key",
                        code="key_payload_mismatch",
                        message="请用原键原参数核对原命令",
                    ),
                ),
            )
        return _out(previous, is_replay=True)
    require_version(dashboard, batch.expected_version)
    pre_state = await load_state(session, dashboard.id)
    pre_document = build_snapshot_document(dashboard, pre_state)
    changed = await _apply_targets(
        session, identity.dashboard, batch, catalog, pre_state=pre_state
    )
    if changed:
        record_snapshot(
            session,
            dashboard=dashboard,
            state=pre_state,
            source_action="pre_edit",
            created_by=identity.caller,
            document=pre_document,
        )
        bump_version(dashboard)
    row = EditReceipt(
        dashboard_id=dashboard.id,
        caller_id=identity.caller,
        command_id=identity.command,
        digest=digest,
        base_version=batch.expected_version,
        saved_version=dashboard.row_version,
        node_ids=changed,
    )
    session.add(row)
    await session.flush()
    return _out(row, is_replay=False)


def _json_equal(left: object, right: object) -> bool:
    """按 JSON 语义严格比较两个值是否相等。

    Args: left, right。
    """
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, dict) and isinstance(right, dict):
        left_map = cast(dict[object, object], left)
        right_map = cast(dict[object, object], right)
        return left_map.keys() == right_map.keys() and all(
            _json_equal(left_map[k], right_map[k]) for k in left_map
        )
    if isinstance(left, list) and isinstance(right, list):
        left_items = cast(list[object], left)
        right_items = cast(list[object], right)
        return len(left_items) == len(right_items) and all(
            _json_equal(a, b)
            for a, b in zip(left_items, right_items, strict=True)
        )
    return left == right


async def _load_edit_targets(
    session: AsyncSession,
    dashboard_id: UUID,
    ids: list[UUID],
    pre_state: DashboardState | None,
) -> tuple[dict[UUID, DashboardNode], dict[UUID, list[DashboardBinding]]]:
    """解析编辑目标节点及其需要重映射保护的绑定集合。

    Args: session, dashboard_id, ids, pre_state。
    """
    if pre_state is None:
        nodes = await edit_targets(session, dashboard_id, ids)
    else:
        id_set = set(ids)
        nodes = {node.id: node for node in pre_state.nodes if node.id in id_set}
    if len(nodes) != len(ids):
        raise NodeNotFound("修改目标不在此大屏内")
    remap_ids = [
        node.id
        for node in nodes.values()
        if supports_binding_remap(node.module_type)
    ]
    bindings_by_node: dict[UUID, list[DashboardBinding]] = {}
    if remap_ids:
        if pre_state is None:
            for binding in await binding_crud.list_by_nodes(session, remap_ids):
                bindings_by_node.setdefault(binding.node_id, []).append(binding)
        else:
            for node_id in remap_ids:
                bindings_by_node[node_id] = pre_state.bindings_of(node_id)
    return nodes, bindings_by_node


async def _apply_targets(
    session: AsyncSession,
    dashboard_id: UUID,
    batch: EditBatch,
    catalog: ModuleCatalog,
    *,
    pre_state: DashboardState | None = None,
) -> list[UUID]:
    """校验目标节点并应用批量配置与几何属性修改。

    Args: session, dashboard_id, batch, catalog, pre_state。
    """
    ids = [e.node_id for e in batch.edits]
    nodes, bindings_by_node = await _load_edit_targets(
        session, dashboard_id, ids, pre_state
    )
    changed: list[UUID] = []
    for edit in batch.edits:
        node = nodes[edit.node_id]
        previous_config = node.config_json
        config, _ = apply_config_edit(
            previous_config, edit, node.module_type, catalog
        )
        node_bindings = bindings_by_node.get(node.id, [])
        remap_plan = plan_binding_remap(
            node.module_type,
            previous_config,
            config,
            snapshots_from_models(node_bindings),
        )
        shape = edit.geometry.model_dump(exclude_none=True, by_alias=True)
        different = any(
            getattr(node, _GEOMETRY[key]) != value
            for key, value in shape.items()
        )
        is_config_changed = not _json_equal(config, previous_config)
        if different or is_config_changed or remap_plan.has_changes:
            changed.append(node.id)
        node.config_json = config
        if is_config_changed and hasattr(node, "_sa_instance_state"):
            flag_modified(node, "config_json")
        for key, value in shape.items():
            setattr(node, _GEOMETRY[key], value)
        if remap_plan.has_changes:
            await apply_db_binding_remap(session, node_bindings, remap_plan)
    return changed

"""提供大屏节点树的模块类型、父子关系与键唯一性校验能力。"""

import uuid
from collections.abc import Sequence

from lib.errors import FieldError
from platform_server.apps.dashboard.services.drafts import NodeDraft, at_field
from platform_server.apps.dashboard.services.module_catalog import (
    ModuleCatalog,
)


def check_nodes(
    nodes: Sequence[NodeDraft], *, catalog: ModuleCatalog
) -> list[FieldError]:
    """校验最终形态的节点树并返回全部结构问题。

    Args: nodes, catalog。
    """
    return [
        *_check_module_types(nodes, catalog=catalog),
        *_check_parents(nodes),
        *_check_client_keys(nodes),
    ]


def _check_module_types(
    nodes: Sequence[NodeDraft], *, catalog: ModuleCatalog
) -> list[FieldError]:
    """校验所有节点的模块类型是否已注册。

    Args: nodes, catalog。
    """
    known = catalog.known_types()
    return [
        FieldError(
            field=at_field(node.field_path, "module_type"),
            code="module_type_unknown",
            message=f"模块类型未注册：{node.module_type}",
        )
        for node in nodes
        if node.module_type not in known
    ]


def _check_parents(nodes: Sequence[NodeDraft]) -> list[FieldError]:
    """校验节点父子引用的有效性及是否存在成环。

    Args: nodes。
    """
    known = {node.node_id for node in nodes}
    found: list[FieldError] = []
    for node in nodes:
        if node.parent_id is None:
            continue
        if node.parent_id == node.node_id:
            found.append(
                _parent_error(node, "parent_is_self", "父节点不能是自己")
            )
        elif node.parent_id not in known:
            found.append(
                _parent_error(node, "parent_not_found", "父节点不存在")
            )
    found.extend(_check_cycles(nodes))
    return found


def _check_cycles(nodes: Sequence[NodeDraft]) -> list[FieldError]:
    """检查节点树中是否存在成环引用并返回对应问题。

    Args: nodes。
    """
    parents = {
        node.node_id: (
            None if node.parent_id == node.node_id else node.parent_id
        )
        for node in nodes
    }
    on_cycle = _cycle_members(parents)
    return [
        _parent_error(node, "parent_cycle", "节点树成环")
        for node in nodes
        if node.node_id in on_cycle
    ]


def _cycle_members(
    parents: dict[uuid.UUID, uuid.UUID | None],
) -> set[uuid.UUID]:
    """找出父节点映射关系中处于环上的全部节点标识。

    Args: parents。
    """
    settled: set[uuid.UUID] = set()
    on_cycle: set[uuid.UUID] = set()
    for start in parents:
        walked: list[uuid.UUID] = []
        seen: set[uuid.UUID] = set()
        current: uuid.UUID | None = start
        while current is not None and current not in settled:
            if current in seen:
                on_cycle.update(walked[walked.index(current) :])
                break
            seen.add(current)
            walked.append(current)
            current = parents.get(current)
        settled.update(walked)
    return on_cycle


def _check_client_keys(nodes: Sequence[NodeDraft]) -> list[FieldError]:
    """校验同一大屏内节点自定义键的唯一性。

    Args: nodes。
    """
    seen: dict[str, uuid.UUID] = {}
    found: list[FieldError] = []
    for node in nodes:
        key = node.client_key
        if key is None:
            continue
        if key in seen and seen[key] != node.node_id:
            found.append(
                FieldError(
                    field=at_field(node.field_path, "client_key"),
                    code="client_key_taken",
                    message=f"同一张大屏里已有这个 client_key：{key}",
                )
            )
            continue
        seen[key] = node.node_id
    return found


def _parent_error(node: NodeDraft, code: str, message: str) -> FieldError:
    """构造指向节点父级引用字段的校验错误。

    Args: node, code, message。
    """
    return FieldError(
        field=at_field(node.field_path, "parent_id"),
        code=code,
        message=message,
    )

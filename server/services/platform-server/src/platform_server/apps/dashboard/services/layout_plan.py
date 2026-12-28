"""构建整树替换计划，分配并保持节点与绑定标识及生成校验形态。"""

import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Protocol

from lib.errors import FieldError
from lib.utils.ids import uuid7
from platform_server.apps.dashboard.errors import LayoutInvalid
from platform_server.apps.dashboard.models import DashboardBinding
from platform_server.apps.dashboard.schemas import (
    BindingCreateIn,
    LayoutNodeIn,
    ReplaceLayoutIn,
)
from platform_server.apps.dashboard.services.drafts import (
    BindingDraft,
    NodeDraft,
    same_compute_payload,
)
from platform_server.apps.dashboard.services.state import DashboardState


class NodeColumnSource(Protocol):
    """描述可映射为画布节点持久化列字典的只读输入契约。"""

    @property
    def client_key(self) -> str | None:
        """返回节点稳定键。"""
        ...

    @property
    def module_type(self) -> str:
        """返回节点模块类型。"""
        ...

    @property
    def x_px(self) -> int:
        """返回节点横向像素坐标。"""
        ...

    @property
    def y_px(self) -> int:
        """返回节点纵向像素坐标。"""
        ...

    @property
    def width_px(self) -> int:
        """返回节点像素宽度。"""
        ...

    @property
    def height_px(self) -> int:
        """返回节点像素高度。"""
        ...

    @property
    def z_index(self) -> int:
        """返回节点层级顺序。"""
        ...

    @property
    def is_visible(self) -> bool:
        """返回节点可见状态。"""
        ...

    @property
    def config_json(self) -> dict[str, Any]:
        """返回节点配置字典。"""
        ...


class BindingColumnSource(Protocol):
    """描述可映射为数据绑定持久化列字典的只读输入契约。"""

    @property
    def field_key(self) -> str:
        """返回绑定槽位键。"""
        ...

    @property
    def source_kind(self) -> str:
        """返回绑定来源类型。"""
        ...

    @property
    def node_key(self) -> str | None:
        """返回采集点位身份键。"""
        ...

    @property
    def static_value_json(self) -> Any:
        """返回静态绑定值。"""
        ...

    @property
    def compute_json(self) -> dict[str, Any] | None:
        """返回派生计算配置。"""
        ...

    @property
    def detail_json(self) -> dict[str, Any] | None:
        """返回绑定来源详情配置。"""
        ...

    @property
    def transform_json(self) -> dict[str, Any] | None:
        """返回数值变换配置。"""
        ...


@dataclass(frozen=True)
class PlannedBinding:
    """替换计划里的一条绑定。"""

    binding_id: uuid.UUID
    node_id: uuid.UUID
    entry: BindingCreateIn
    field_path: str


@dataclass(frozen=True)
class PlannedNode:
    """替换计划里的一个节点。"""

    node_id: uuid.UUID
    entry: LayoutNodeIn
    field_path: str
    bindings: list[PlannedBinding]


@dataclass(frozen=True)
class LayoutPlan:
    """一次整树替换的全部目标状态。"""

    nodes: list[PlannedNode]

    def node_ids(self) -> set[uuid.UUID]:
        """计划里全部节点 id。"""
        return {node.node_id for node in self.nodes}

    def binding_ids(self) -> set[uuid.UUID]:
        """计划里全部绑定 id。"""
        return {
            binding.binding_id
            for node in self.nodes
            for binding in node.bindings
        }

    def node_drafts(self) -> list[NodeDraft]:
        """节点的校验形态。"""
        return [
            NodeDraft(
                node_id=node.node_id,
                parent_id=node.entry.parent_id,
                client_key=node.entry.client_key,
                module_type=node.entry.module_type,
                field_path=node.field_path,
            )
            for node in self.nodes
        ]

    def binding_drafts(
        self,
        state: DashboardState,
        *,
        should_check_all_compute: bool = False,
    ) -> list[BindingDraft]:
        """生成计划内全部绑定的校验形态。

        Args: state, should_check_all_compute。
        """
        previous = (
            {}
            if should_check_all_compute
            else {binding.id: binding for binding in state.bindings}
        )
        modules = (
            {}
            if should_check_all_compute
            else {node.id: node.module_type for node in state.nodes}
        )
        return [
            BindingDraft(
                node_id=binding.node_id,
                field_key=binding.entry.field_key,
                source_kind=binding.entry.source_kind,
                field_path=binding.field_path,
                node_key=binding.entry.node_key,
                compute_json=binding.entry.compute_json,
                detail_json=binding.entry.detail_json,
                static_value_json=binding.entry.static_value_json,
                has_static_value=binding.entry.static_value_json is not None,
                should_check_compute_details=(
                    should_check_all_compute
                    or modules.get(node.node_id) != node.entry.module_type
                    or binding_changed(
                        binding, previous.get(binding.binding_id)
                    )
                ),
            )
            for node in self.nodes
            for binding in node.bindings
        ]


def binding_changed(
    planned: PlannedBinding, previous: DashboardBinding | None
) -> bool:
    """判断计划绑定相较原记录是否发生影响派生规格的变更。

    Args: planned, previous。
    """
    return (
        previous is None
        or previous.node_id != planned.node_id
        or previous.field_key != planned.entry.field_key
        or previous.source_kind != planned.entry.source_kind
        or not same_compute_payload(
            previous.compute_json, planned.entry.compute_json
        )
    )


def build_plan(payload: ReplaceLayoutIn) -> LayoutPlan:
    """为计划中的每个节点与绑定确定标识。

    Args: payload。
    """
    nodes: list[PlannedNode] = []
    duplicates: list[FieldError] = []
    seen: set[uuid.UUID] = set()
    for index, entry in enumerate(payload.nodes):
        path = f"nodes[{index}]"
        node_id = entry.id or uuid7()
        duplicates.extend(_claim(seen, node_id, f"{path}.id", "节点"))
        nodes.append(
            PlannedNode(
                node_id=node_id,
                entry=entry,
                field_path=path,
                bindings=_plan_bindings(entry, node_id, path, seen, duplicates),
            )
        )
    if duplicates:
        raise LayoutInvalid(
            "同一次替换里出现了重复的 id", details=tuple(duplicates)
        )
    return LayoutPlan(nodes=nodes)


def _plan_bindings(
    entry: LayoutNodeIn,
    node_id: uuid.UUID,
    path: str,
    seen: set[uuid.UUID],
    duplicates: list[FieldError],
) -> list[PlannedBinding]:
    """为节点下的绑定列表规划标识并检查重复。

    Args: entry, node_id, path, seen, duplicates。
    """
    planned: list[PlannedBinding] = []
    for index, item in enumerate(entry.bindings):
        binding_path = f"{path}.bindings[{index}]"
        binding_id = item.id or uuid7()
        duplicates.extend(
            _claim(seen, binding_id, f"{binding_path}.id", "绑定")
        )
        planned.append(
            PlannedBinding(
                binding_id=binding_id,
                node_id=node_id,
                entry=item,
                field_path=binding_path,
            )
        )
    return planned


def _claim(
    seen: set[uuid.UUID], identity: uuid.UUID, field: str, label: str
) -> list[FieldError]:
    """登记标识并在本次替换内重复时返回字段错误。

    Args: seen, identity, field, label。
    """
    if identity in seen:
        return [
            FieldError(
                field=field,
                code="duplicate_id",
                message=f"这一次替换里已经出现过这个{label} id",
            )
        ]
    seen.add(identity)
    return []


def node_column_values(
    entry: NodeColumnSource, *, parent_id: uuid.UUID | None
) -> dict[str, Any]:
    """提取节点输入模型中可直接持久化的列字典。

    Args: entry, parent_id。
    """
    return {
        "parent_id": parent_id,
        "client_key": entry.client_key,
        "module_type": entry.module_type,
        "x_px": entry.x_px,
        "y_px": entry.y_px,
        "width_px": entry.width_px,
        "height_px": entry.height_px,
        "z_index": entry.z_index,
        "is_visible": entry.is_visible,
        "config_json": entry.config_json,
    }


def node_values(entry: LayoutNodeIn) -> dict[str, Any]:
    """一个节点条目里可直接赋值的列。

    Args: entry。
    """
    return node_column_values(entry, parent_id=entry.parent_id)


def binding_values(entry: BindingColumnSource) -> dict[str, Any]:
    """一条绑定条目里可直接赋值的列。

    Args: entry。
    """
    return {
        "field_key": entry.field_key,
        "source_kind": entry.source_kind,
        "node_key": entry.node_key,
        "static_value_json": entry.static_value_json,
        "compute_json": entry.compute_json,
        "detail_json": entry.detail_json,
        "transform_json": entry.transform_json,
    }


def order_parent_first[NodeT](
    nodes: Sequence[NodeT],
    *,
    node_id_of: Callable[[NodeT], uuid.UUID],
    parent_id_of: Callable[[NodeT], uuid.UUID | None],
) -> list[NodeT]:
    """按父节点先于子节点的拓扑顺序排列节点列表。

    Args: nodes, node_id_of, parent_id_of。
    """
    by_id = {node_id_of(node): node for node in nodes}
    ordered: list[NodeT] = []
    placed: set[uuid.UUID] = set()
    pending = list(nodes)
    while pending:
        ready = [
            node
            for node in pending
            if parent_id_of(node) not in by_id or parent_id_of(node) in placed
        ]
        if not ready:
            ordered.extend(pending)
            break
        ordered.extend(ready)
        placed.update(node_id_of(node) for node in ready)
        pending = [node for node in pending if node_id_of(node) not in placed]
    return ordered


def in_parent_first_order(nodes: Sequence[PlannedNode]) -> list[PlannedNode]:
    """按父节点先于子节点的顺序排列计划节点。

    Args: nodes。
    """
    return order_parent_first(
        nodes,
        node_id_of=lambda node: node.node_id,
        parent_id_of=lambda node: node.entry.parent_id,
    )

"""提供大屏节点与绑定状态的读取及校验对象构造功能。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dashboard.crud import binding_crud, node_crud
from platform_server.apps.dashboard.models import (
    DashboardBinding,
    DashboardNode,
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
) -> list[BindingDraft]:
    """将绑定集合转换为校验草稿，并支持替换或排除指定绑定。

    Args: bindings, replaced, dropped_id。
    """
    drafts = [
        binding_draft_of(item, field_path=existing_binding_path(item.id))
        for item in bindings
        if item.id != dropped_id
    ]
    if replaced is not None:
        drafts.append(replaced)
    return drafts

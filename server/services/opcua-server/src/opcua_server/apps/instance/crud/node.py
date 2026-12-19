"""地址空间节点数据访问。"""

import uuid
from collections.abc import Collection

from sqlalchemy import Select, String, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import LIKE_ESCAPE, CrudBase, escape_like
from opcua_server.apps.instance.models import Node

_NUMERIC_NODE_ID_PREFIX = "ns=2;i="
_NUMERIC_IDENTIFIER_MAX = 2**32 - 1

SORTABLE = {
    "browse_name": Node.browse_name,
    "identifier": Node.identifier,
    "created_at": Node.created_at,
}
DEFAULT_ORDER = (Node.browse_name.asc(),)


class NodeCrud(CrudBase[Node]):
    """`opcua_nodes` 的数据访问。"""

    def __init__(self) -> None:
        super().__init__(Node)

    async def get_by_identifier(
        self, session: AsyncSession, *, instance_id: uuid.UUID, identifier: str
    ) -> Node | None:
        """按实例内的标识取节点。

        Args: session, instance_id, identifier。
        """
        result = await session.execute(
            select(Node).where(
                Node.instance_id == instance_id,
                Node.identifier == identifier,
            )
        )
        return result.scalars().one_or_none()

    async def has_property_browse_name_conflict(
        self,
        session: AsyncSession,
        *,
        instance_id: uuid.UUID,
        parent_id: uuid.UUID | None,
        browse_name: str,
        node_class: str,
        exclude_id: uuid.UUID | None = None,
    ) -> bool:
        """检查同一父节点下是否与 property 节点的 BrowseName 冲突。

        Args: session, instance_id, parent_id, browse_name, node_class,
            exclude_id。
        """
        parent_filter = (
            Node.parent_id.is_(None)
            if parent_id is None
            else Node.parent_id == parent_id
        )
        statement = select(Node.id).where(
            Node.instance_id == instance_id,
            parent_filter,
            Node.browse_name == browse_name,
        )
        if node_class != "property":
            statement = statement.where(Node.node_class == "property")
        if exclude_id is not None:
            statement = statement.where(Node.id != exclude_id)
        result = await session.execute(statement.limit(1))
        return result.scalar_one_or_none() is not None

    async def list_by_ids(
        self,
        session: AsyncSession,
        *,
        instance_id: uuid.UUID,
        ids: Collection[uuid.UUID],
    ) -> list[Node]:
        """按行 id 批量取同一实例下的节点。

        ⚠ 结果**可能比入参少**：问到的 id 里有已删除的、或属于别的实例的。
        调用方按 id 自己对齐，不许按下标对齐。

        Args: session, instance_id, ids。
        """
        if not ids:
            return []
        result = await session.execute(
            select(Node).where(
                Node.instance_id == instance_id, Node.id.in_(ids)
            )
        )
        return list(result.scalars().all())

    async def list_of_instance(
        self, session: AsyncSession, instance_id: uuid.UUID
    ) -> list[Node]:
        """取某实例的全部节点，供启动时一次性建出地址空间。

        ⚠ 建树要一次取全：逐个节点各查一次父节点是典型的 N+1，
        而地址空间在实例启动的热路径上。

        Args: session, instance_id。
        """
        result = await session.execute(
            select(Node)
            .where(Node.instance_id == instance_id)
            .order_by(Node.created_at.asc())
        )
        return list(result.scalars().all())

    async def children_of(
        self, session: AsyncSession, parent_id: uuid.UUID
    ) -> list[Node]:
        """取直接子节点。

        Args: session, parent_id。
        """
        result = await session.execute(
            select(Node)
            .where(Node.parent_id == parent_id)
            .order_by(Node.browse_name.asc())
        )
        return list(result.scalars().all())

    async def count_by_instances(
        self, session: AsyncSession, instance_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """一批实例各自的节点数，一次查询；没有节点的实例不在结果里。

        Args: session, instance_ids。
        """
        if not instance_ids:
            return {}
        result = await session.execute(
            select(Node.instance_id, func.count())
            .where(Node.instance_id.in_(list(instance_ids)))
            .group_by(Node.instance_id)
        )
        return {instance_id: int(count) for instance_id, count in result.all()}

    async def count_of_instance(
        self, session: AsyncSession, instance_id: uuid.UUID
    ) -> int:
        """某实例的节点数。

        Args: session, instance_id。
        """
        result = await session.execute(
            select(func.count())
            .select_from(Node)
            .where(Node.instance_id == instance_id)
        )
        return int(result.scalar_one())

    @staticmethod
    def build_query(
        *, instance_id: uuid.UUID, keyword: str | None
    ) -> Select[tuple[Node]]:
        """按实例与关键字构造列表查询。

        Args: instance_id, keyword。
        """
        statement = select(Node).where(Node.instance_id == instance_id)
        if keyword:
            pattern = f"%{escape_like(keyword.lower())}%"
            node_id = (
                case(
                    (
                        Node.identifier_kind == "numeric",
                        _NUMERIC_NODE_ID_PREFIX,
                    ),
                    else_="ns=2;s=",
                )
                + Node.identifier
            )
            predicates = [
                func.lower(Node.browse_name).like(pattern, escape=LIKE_ESCAPE),
                func.lower(Node.identifier).like(pattern, escape=LIKE_ESCAPE),
                node_id == keyword,
                Node.id.cast(String) == keyword.lower(),
            ]
            canonical_numeric = _canonical_numeric_identifier(keyword)
            if canonical_numeric is not None:
                normalized_identifier = func.coalesce(
                    func.nullif(func.ltrim(Node.identifier, "0"), ""), "0"
                )
                predicates.append(
                    (Node.identifier_kind == "numeric")
                    & (Node.identifier != "")
                    & (normalized_identifier == canonical_numeric)
                )
            statement = statement.where(or_(*predicates))
        return statement


def _canonical_numeric_identifier(keyword: str) -> str | None:
    """将标准或带前导零的 `ns=2;i=<UInt32>` 归一化为无前导零十进制串。

    Args: keyword。
    """
    if not keyword.startswith(_NUMERIC_NODE_ID_PREFIX):
        return None
    raw = keyword[len(_NUMERIC_NODE_ID_PREFIX) :]
    if not raw or not raw.isascii() or not raw.isdecimal():
        return None
    number = int(raw)
    if number > _NUMERIC_IDENTIFIER_MAX:
        return None
    return str(number)


node_crud = NodeCrud()

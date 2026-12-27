"""提供地址空间节点的数据访问能力。"""

import uuid
from collections.abc import Collection

from sqlalchemy import ColumnElement, Select, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import LIKE_ESCAPE, CrudBase, escape_like, trim_leading
from opcua_server.apps.instance.models import Node

_NUMERIC_NODE_ID_PREFIX = "ns=2;i="  # 数值节点标识前缀
_NUMERIC_IDENTIFIER_MAX = 2**32 - 1  # 数值标识上限


def _normalized_numeric_identifier() -> ColumnElement[str]:
    """返回去除前导零后的数值节点标识表达式。"""
    return func.coalesce(
        func.nullif(trim_leading(Node.identifier, "0"), ""), "0"
    )


class NodeCrud(CrudBase[Node]):
    """提供地址空间节点记录的读写与查询接口。"""

    def __init__(self) -> None:
        """初始化节点数据访问对象。"""
        super().__init__(Node)

    async def get_by_identifier(
        self, session: AsyncSession, *, instance_id: uuid.UUID, identifier: str
    ) -> Node | None:
        """按实例与节点标识查询节点记录。

        Args: session, instance_id, identifier。
        """
        result = await session.execute(
            select(Node).where(
                Node.instance_id == instance_id,
                Node.identifier == identifier,
            )
        )
        return result.scalars().one_or_none()

    async def has_numeric_alias(
        self,
        session: AsyncSession,
        *,
        instance_id: uuid.UUID,
        canonical_identifier: str,
    ) -> bool:
        """检查实例内是否存在与规范数值标识等价的数值节点。

        Args: session, instance_id, canonical_identifier。
        """
        result = await session.execute(
            select(Node.id)
            .where(
                Node.instance_id == instance_id,
                Node.identifier_kind == "numeric",
                Node.identifier != "",
                _normalized_numeric_identifier() == canonical_identifier,
            )
            .limit(1)
        )
        return result.scalar_one_or_none() is not None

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
        """检查同父节点下是否存在属性浏览名冲突。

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
        """按标识集合批量读取指定实例下的节点。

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
        """列出指定实例的全部节点。

        Args: session, instance_id。
        """
        result = await session.execute(
            select(Node)
            .where(Node.instance_id == instance_id)
            .order_by(Node.created_at.asc())
        )
        return list(result.scalars().all())

    async def count_by_instances(
        self, session: AsyncSession, instance_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, int]:
        """批量统计多个实例各自的节点数量。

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
        """统计指定实例的节点总数。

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
        """按实例与关键字构造节点列表查询条件。

        Args: instance_id, keyword。
        """
        statement = select(Node).where(Node.instance_id == instance_id)
        if keyword:
            pattern = f"%{escape_like(keyword.lower())}%"
            node_id = func.concat(
                case(
                    (
                        Node.identifier_kind == "numeric",
                        _NUMERIC_NODE_ID_PREFIX,
                    ),
                    else_="ns=2;s=",
                ),
                Node.identifier,
            )
            predicates = [
                func.lower(Node.browse_name).like(pattern, escape=LIKE_ESCAPE),
                func.lower(Node.identifier).like(pattern, escape=LIKE_ESCAPE),
                node_id == keyword,
            ]
            parsed_id = _try_parse_uuid(keyword)
            if parsed_id is not None:
                predicates.append(Node.id == parsed_id)
            canonical_numeric = _canonical_numeric_identifier(keyword)
            if canonical_numeric is not None:
                predicates.append(
                    (Node.identifier_kind == "numeric")
                    & (Node.identifier != "")
                    & (_normalized_numeric_identifier() == canonical_numeric)
                )
            statement = statement.where(or_(*predicates))
        return statement


def _try_parse_uuid(raw: str) -> uuid.UUID | None:
    """尝试将关键词解析为 UUID，非法格式返回空。Args: raw。"""
    try:
        return uuid.UUID(raw.strip())
    except ValueError:
        return None


def _canonical_numeric_identifier(keyword: str) -> str | None:
    """提取并校验数值节点标识的规范数字文本。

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

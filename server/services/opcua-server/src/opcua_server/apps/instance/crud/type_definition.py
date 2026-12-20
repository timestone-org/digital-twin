"""提供自定义类型定义的数据访问能力。"""

import uuid

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from opcua_server.apps.instance.models import TypeDefinition

SORTABLE = {  # 可排序字段
    "browse_name": TypeDefinition.browse_name,
    "kind": TypeDefinition.kind,
    "created_at": TypeDefinition.created_at,
}
DEFAULT_ORDER = (TypeDefinition.browse_name.asc(),)  # 默认排序规则


class TypeDefinitionCrud(CrudBase[TypeDefinition]):
    """提供类型定义记录的读写与查询接口。"""

    def __init__(self) -> None:
        """初始化类型定义数据访问对象。"""
        super().__init__(TypeDefinition)

    async def get_by_identifier(
        self, session: AsyncSession, *, instance_id: uuid.UUID, identifier: str
    ) -> TypeDefinition | None:
        """按实例与标识查询类型定义。

        Args: session, instance_id, identifier。
        """
        result = await session.execute(
            select(TypeDefinition).where(
                TypeDefinition.instance_id == instance_id,
                TypeDefinition.identifier == identifier,
            )
        )
        return result.scalars().one_or_none()

    async def list_of_instance(
        self, session: AsyncSession, instance_id: uuid.UUID
    ) -> list[TypeDefinition]:
        """列出指定实例的全部类型定义。

        Args: session, instance_id。
        """
        result = await session.execute(
            select(TypeDefinition)
            .where(TypeDefinition.instance_id == instance_id)
            .order_by(TypeDefinition.created_at.asc())
        )
        return list(result.scalars().all())

    @staticmethod
    def build_query(
        *, instance_id: uuid.UUID, kind: str | None
    ) -> Select[tuple[TypeDefinition]]:
        """按实例与种类构造类型定义列表查询条件。

        Args: instance_id, kind。
        """
        statement = select(TypeDefinition).where(
            TypeDefinition.instance_id == instance_id
        )
        if kind:
            statement = statement.where(
                func.lower(TypeDefinition.kind) == kind.lower()
            )
        return statement


type_definition_crud = TypeDefinitionCrud()

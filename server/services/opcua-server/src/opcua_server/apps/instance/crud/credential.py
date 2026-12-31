"""提供实例凭据的数据访问能力。"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from opcua_server.apps.instance.models import Credential


class CredentialCrud(CrudBase[Credential]):
    """提供实例凭据记录的读写接口。"""

    def __init__(self) -> None:
        """初始化实例凭据数据访问对象。"""
        super().__init__(Credential)

    async def get_by_username(
        self, session: AsyncSession, *, instance_id: uuid.UUID, username: str
    ) -> Credential | None:
        """按实例与用户名查询凭据记录。

        Args: session, instance_id, username。
        """
        result = await session.execute(
            select(Credential).where(
                Credential.instance_id == instance_id,
                Credential.username == username,
            )
        )
        return result.scalars().one_or_none()

    async def list_of_instance(
        self, session: AsyncSession, instance_id: uuid.UUID
    ) -> list[Credential]:
        """列出指定实例的全部凭据记录。

        Args: session, instance_id。
        """
        result = await session.execute(
            select(Credential)
            .where(Credential.instance_id == instance_id)
            .order_by(Credential.username.asc())
        )
        return list(result.scalars().all())


credential_crud = CredentialCrud()

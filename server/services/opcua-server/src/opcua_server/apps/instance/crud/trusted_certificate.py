"""提供客户端信任证书的数据访问能力。"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import CrudBase
from opcua_server.apps.instance.models import TrustedCertificate


class TrustedCertificateCrud(CrudBase[TrustedCertificate]):
    """提供信任证书记录的读写接口。"""

    def __init__(self) -> None:
        """初始化信任证书数据访问对象。"""
        super().__init__(TrustedCertificate)

    async def get_by_fingerprint(
        self, session: AsyncSession, *, instance_id: uuid.UUID, fingerprint: str
    ) -> TrustedCertificate | None:
        """按实例与证书指纹查询信任证书。

        Args: session, instance_id, fingerprint。
        """
        result = await session.execute(
            select(TrustedCertificate).where(
                TrustedCertificate.instance_id == instance_id,
                TrustedCertificate.fingerprint == fingerprint,
            )
        )
        return result.scalars().one_or_none()

    async def list_of_instance(
        self, session: AsyncSession, instance_id: uuid.UUID
    ) -> list[TrustedCertificate]:
        """列出指定实例的全部信任证书。

        Args: session, instance_id。
        """
        result = await session.execute(
            select(TrustedCertificate)
            .where(TrustedCertificate.instance_id == instance_id)
            .order_by(TrustedCertificate.subject.asc())
        )
        return list(result.scalars().all())


trusted_certificate_crud = TrustedCertificateCrud()

"""提供实例在线会话查询、服务器证书下载与上位机凭据及信任证书管理服务。"""

from __future__ import annotations

import secrets
import uuid
from datetime import UTC, datetime
from hashlib import sha256
from typing import TYPE_CHECKING

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from opcua_server.apps.instance.crud import (
    credential_crud,
    instance_crud,
    trusted_certificate_crud,
)
from opcua_server.apps.instance.errors import (
    CredentialNotFound,
    CredentialUsernameTaken,
    InstanceNotFound,
    ServerCertificateNotFound,
    ServerCertificateUnavailable,
    TrustedCertificateDuplicate,
    TrustedCertificateInvalid,
    TrustedCertificateNotFound,
)
from opcua_server.apps.instance.models import (
    Credential,
    Instance,
    TrustedCertificate,
)
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    CredentialCreatedOut,
    CredentialCreateIn,
    CredentialOut,
    SessionOut,
    TrustedCertificateCreateIn,
    TrustedCertificateOut,
)
from opcua_server.apps.instance.services.integrity import flush_or_conflict

if TYPE_CHECKING:
    from opcua_server.apps.instance.services.identity_directory import (
        InstanceIdentityDirectory,
    )

GENERATED_PASSWORD_BYTES = 24  # 自动生成口令的随机字节长度
_PRIVATE_KEY_MARKER = "PRIVATE KEY"  # 私钥文本检测标记
_CREDENTIAL_CONFLICTS = {  # 凭据约束对应的领域冲突映射
    "uq_opcua_instance_credentials_instance_id_username": lambda: (
        CredentialUsernameTaken("该实例下已有同名凭据")
    ),
    "fk_opcua_instance_credentials_instance_id": lambda: InstanceNotFound(
        "实例不存在"
    ),
}
_CERTIFICATE_CONFLICTS = {  # 信任证书约束对应的领域冲突映射
    "uq_opcua_instance_trusted_certs_instance_id_fingerprint": lambda: (
        TrustedCertificateDuplicate("这张证书已在该实例登记过")
    ),
    "fk_opcua_instance_trusted_certs_instance_id": lambda: InstanceNotFound(
        "实例不存在"
    ),
}


class SecurityService:
    """提供实例安全身份与客户端信任管理服务。"""

    def __init__(
        self,
        *,
        database: Database,
        supervisor: InstanceSupervisor,
        identities: InstanceIdentityDirectory,
    ) -> None:
        """初始化安全服务依赖。Args: database, supervisor, identities。"""
        self._database = database
        self._supervisor = supervisor
        self._identities = identities

    async def list_sessions(self, instance_id: uuid.UUID) -> list[SessionOut]:
        """查询指定实例当前的在线会话列表。Args: instance_id。"""
        async with self._database.session() as session:
            await self._require_instance(session, instance_id)
        running = self._supervisor.find(instance_id)
        if running is None:
            return []
        return [
            SessionOut(
                session_id=record.session_id,
                peer=record.peer,
                username=record.username,
                connected_at=record.connected_at,
            )
            for record in running.sessions()
        ]

    async def download_server_certificate(
        self, instance_id: uuid.UUID
    ) -> bytes:
        """获取与实例登记指纹一致的 DER 格式服务器证书。

        Args: instance_id。
        """
        async with self._database.session() as session:
            row = await self._require_instance(session, instance_id)
            fingerprint = row.certificate_fingerprint
        if fingerprint is None:
            raise ServerCertificateNotFound("实例尚未生成服务器证书")
        try:
            certificate = await self._supervisor.read_certificate_der(
                instance_id
            )
        except (OSError, ValueError, x509.InvalidVersion) as error:
            raise ServerCertificateUnavailable("服务器证书暂不可用") from error
        if sha256(certificate).hexdigest() != fingerprint:
            raise ServerCertificateUnavailable("服务器证书与实例登记暂不一致")
        return certificate

    async def list_credentials(
        self, instance_id: uuid.UUID
    ) -> list[CredentialOut]:
        """查询指定实例下的账号凭据列表。Args: instance_id。"""
        async with self._database.session() as session:
            await self._require_instance(session, instance_id)
            rows = await credential_crud.list_of_instance(session, instance_id)
            return [CredentialOut.model_validate(row) for row in rows]

    async def create_credential(
        self, instance_id: uuid.UUID, payload: CredentialCreateIn
    ) -> CredentialCreatedOut:
        """创建实例账号凭据并返回初始明文口令。Args: instance_id, payload。"""
        password = payload.password or secrets.token_urlsafe(
            GENERATED_PASSWORD_BYTES
        )
        hashed = await self._identities.hash_password(password)
        async with self._database.session() as session:
            await self._require_instance(session, instance_id, should_lock=True)
            row = Credential(
                instance_id=instance_id,
                username=payload.username,
                hashed_password=hashed,
            )
            credential_crud.add(session, row)
            await flush_or_conflict(session, _CREDENTIAL_CONFLICTS)
            await session.refresh(row)
            return CredentialCreatedOut(
                credential=CredentialOut.model_validate(row),
                password=password,
            )

    async def delete_credential(
        self, instance_id: uuid.UUID, credential_id: uuid.UUID
    ) -> None:
        """删除指定实例下的账号凭据。Args: instance_id, credential_id。"""
        async with self._database.session() as session:
            row = await credential_crud.get(session, credential_id)
            if row is None or row.instance_id != instance_id:
                raise CredentialNotFound("凭据不存在于该实例")
            await credential_crud.delete(session, row)

    async def list_certificates(
        self, instance_id: uuid.UUID
    ) -> list[TrustedCertificateOut]:
        """查询指定实例的受信任客户端证书列表。Args: instance_id。"""
        async with self._database.session() as session:
            await self._require_instance(session, instance_id)
            rows = await trusted_certificate_crud.list_of_instance(
                session, instance_id
            )
            return [TrustedCertificateOut.model_validate(row) for row in rows]

    async def add_certificate(
        self, instance_id: uuid.UUID, payload: TrustedCertificateCreateIn
    ) -> TrustedCertificateOut:
        """登记一张受信任的客户端公钥证书。Args: instance_id, payload。"""
        parsed = _parse_certificate(payload.certificate_pem)
        async with self._database.session() as session:
            await self._require_instance(session, instance_id, should_lock=True)
            row = TrustedCertificate(
                instance_id=instance_id,
                fingerprint=parsed.fingerprint,
                subject=parsed.subject,
                expires_at=parsed.expires_at,
                public_key_pem=parsed.public_key_pem,
            )
            trusted_certificate_crud.add(session, row)
            await flush_or_conflict(session, _CERTIFICATE_CONFLICTS)
            await session.refresh(row)
            return TrustedCertificateOut.model_validate(row)

    async def delete_certificate(
        self, instance_id: uuid.UUID, certificate_id: uuid.UUID
    ) -> None:
        """删除指定实例下的受信任客户端证书。

        Args: instance_id, certificate_id。
        """
        async with self._database.session() as session:
            row = await trusted_certificate_crud.get(session, certificate_id)
            if row is None or row.instance_id != instance_id:
                raise TrustedCertificateNotFound("证书不存在于该实例")
            await trusted_certificate_crud.delete(session, row)

    @staticmethod
    async def _require_instance(
        session: AsyncSession,
        instance_id: uuid.UUID,
        *,
        should_lock: bool = False,
    ) -> Instance:
        """获取指定实例记录，不存在时抛出异常。

        Args: session, instance_id, should_lock。
        """
        instance = await instance_crud.get(
            session, instance_id, should_lock=should_lock
        )
        if instance is None:
            raise InstanceNotFound("实例不存在")
        return instance


class _ParsedCertificate:
    """表示从客户端公钥证书提取出的可登记摘要信息。"""

    def __init__(
        self,
        *,
        fingerprint: str,
        subject: str,
        expires_at: datetime,
        public_key_pem: str,
    ) -> None:
        """初始化解析后的证书摘要对象。

        Args: fingerprint, subject, expires_at, public_key_pem。
        """
        self.fingerprint = fingerprint
        self.subject = subject
        self.expires_at = expires_at
        self.public_key_pem = public_key_pem


def _parse_certificate(pem: str) -> _ParsedCertificate:
    """解析 PEM 公钥证书并提取指纹、主体与过期时间。Args: pem。"""
    if _PRIVATE_KEY_MARKER in pem:
        raise TrustedCertificateInvalid("只接受公钥证书，输入里含私钥")
    try:
        certificate = x509.load_pem_x509_certificate(pem.encode("utf-8"))
    except ValueError as error:
        raise TrustedCertificateInvalid("证书无法解析") from error
    digest = certificate.fingerprint(hashes.SHA256()).hex()
    public_pem = certificate.public_bytes(serialization.Encoding.PEM)
    subject = certificate.subject.rfc4514_string().strip()
    if not subject:
        subject = _fallback_subject(certificate, digest)
    return _ParsedCertificate(
        fingerprint=digest,
        subject=subject,
        expires_at=certificate.not_valid_after_utc.astimezone(UTC),
        public_key_pem=public_pem.decode("ascii"),
    )


def _fallback_subject(certificate: x509.Certificate, digest: str) -> str:
    """在证书主体为空时提取替代标识。Args: certificate, digest。"""
    try:
        san = certificate.extensions.get_extension_for_class(
            x509.SubjectAlternativeName
        ).value
    except x509.ExtensionNotFound:
        return f"sha256:{digest[:16]}"
    for kind in (x509.UniformResourceIdentifier, x509.DNSName):
        for candidate in san.get_values_for_type(kind):
            cleaned = candidate.strip()
            if cleaned:
                return cleaned
    return f"sha256:{digest[:16]}"

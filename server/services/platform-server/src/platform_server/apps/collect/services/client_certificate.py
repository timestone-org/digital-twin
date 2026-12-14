"""从采集器返回的同一份 DER 公钥证书生成预览和下载内容。"""

from base64 import b64decode
from hashlib import sha256

from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding

from collectwire.opcua import MAX_CERTIFICATE_DER_BYTES, ClientCertificateIssue
from lib.utils.timeutils import utcnow
from platform_server.apps.collect.errors import (
    ClientCertificateConflict,
    ClientCertificateUnconfirmed,
    CommandFailed,
)
from platform_server.apps.collect.schemas.source import ClientCertificateOut
from platform_server.apps.collect.services.command_bus import CommandBus


async def read_client_certificate(
    bus: CommandBus,
) -> ClientCertificateOut | None:
    """读取当前部署的 OPC UA 客户端证书。Args: bus。"""
    reply = await bus.client_certificate()
    if reply.certificate_der is None:
        return None
    return _describe(reply.certificate_der, reply.can_replace)


async def issue_client_certificate(
    bus: CommandBus, issue: ClientCertificateIssue
) -> ClientCertificateOut:
    """签发成功必须返回可核对的新公钥证书。Args: bus, issue。"""
    reply = await bus.client_certificate(issue)
    if reply.certificate_der is None:
        raise ClientCertificateUnconfirmed(
            "未收到新证书，请重新读取客户端证书后核对"
        )
    certificate = _describe(reply.certificate_der, reply.can_replace)
    if certificate.sha256 == issue.expected_sha256:
        raise ClientCertificateUnconfirmed(
            "未确认客户端证书已更换，请重新读取后核对"
        )
    return certificate


async def require_client_certificate(bus: CommandBus) -> None:
    """提交加密连接之前确认当前采集器已有有效身份。Args: bus。"""
    certificate = await read_client_certificate(bus)
    if certificate is None:
        raise ClientCertificateConflict(
            "请先在 OPC UA 采集页打开「客户端证书」，创建客户端证书后再连接"
        )
    if (
        not certificate.not_valid_before
        <= utcnow()
        <= certificate.not_valid_after
    ):
        raise ClientCertificateConflict(
            "客户端证书不在有效期内，请检查时间或更换证书"
        )


def _describe(encoded: str, can_replace: bool) -> ClientCertificateOut:
    """校验返回的 DER 并提取展示字段。Args: encoded, can_replace。"""
    try:
        raw = b64decode(encoded, validate=True)
        cert = x509.load_der_x509_certificate(raw)
        if (
            len(raw) > MAX_CERTIFICATE_DER_BYTES
            or cert.public_bytes(Encoding.DER) != raw
        ):
            raise ValueError
        names = cert.extensions.get_extension_for_class(
            x509.SubjectAlternativeName
        )
        uris = names.value.get_values_for_type(x509.UniformResourceIdentifier)
        if len(uris) != 1 or not uris[0]:
            raise ValueError
        return ClientCertificateOut(
            subject=cert.subject.rfc4514_string(),
            issuer=cert.issuer.rfc4514_string(),
            application_uri=uris[0],
            sha256=sha256(raw).hexdigest(),
            not_valid_before=cert.not_valid_before_utc,
            not_valid_after=cert.not_valid_after_utc,
            certificate_der=encoded,
            can_replace=can_replace,
        )
    except (ValueError, x509.ExtensionNotFound, x509.DuplicateExtension):
        raise CommandFailed(
            "采集器返回的客户端证书无效，请检查证书配置"
        ) from None

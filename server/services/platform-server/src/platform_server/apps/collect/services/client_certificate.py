"""从采集器返回的同一份 DER 公钥证书生成预览和下载内容。"""

from base64 import b64decode
from hashlib import sha256

from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding

from collectwire.opcua import MAX_CERTIFICATE_DER_BYTES
from platform_server.apps.collect.errors import CommandFailed
from platform_server.apps.collect.schemas.source import ClientCertificateOut
from platform_server.apps.collect.services.command_bus import CommandBus


async def read_client_certificate(
    bus: CommandBus,
) -> ClientCertificateOut | None:
    """读取当前部署的 OPC UA 客户端证书。Args: bus。"""
    reply = await bus.read_client_certificate()
    if reply.certificate_der is None:
        return None
    try:
        raw = b64decode(reply.certificate_der, validate=True)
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
            certificate_der=reply.certificate_der,
        )
    except (ValueError, x509.ExtensionNotFound, x509.DuplicateExtension):
        raise CommandFailed(
            "采集器返回的客户端证书无效，请检查证书配置"
        ) from None

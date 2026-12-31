"""提供 OPC UA 加密通道证书校验与安全会话装配能力。"""

import asyncio
import os
import re
from base64 import b64decode
from binascii import Error as Base64Error
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import partial
from hashlib import sha256
from ipaddress import ip_address
from pathlib import Path
from typing import Protocol, cast
from urllib.parse import urlsplit

from asyncua import Client, ua
from asyncua.crypto.security_policies import SecurityPolicyBasic256Sha256
from asyncua.crypto.uacrypto import CertProperties
from asyncua.crypto.validator import (
    CertificateValidator,
    CertificateValidatorOptions,
)
from asyncua.ua.uaerrors import (
    BadCertificateUntrusted,
    BadSecurityChecksFailed,
)
from cryptography import x509
from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import load_pem_private_key

from collector_server.apps.collect.drivers.base import DriverConnection
from collector_server.apps.collect.drivers.opcua.connection import open_session
from collector_server.apps.collect.drivers.opcua.mapping import (
    SecureChannelRejected,
    UnsupportedSecurity,
)
from collector_server.apps.collect.drivers.opcua.pki import (
    APPLICATION_NAME,
    CERTIFICATE_FILE,
    MIN_RSA_BITS,
    PRIVATE_KEY_FILE,
    existing_identity_directory,
    require_identity_directory,
)
from collectwire.opcua import (
    CERTIFICATE_DER_OPTION,
    MAX_CERTIFICATE_BASE64_CHARS,
    MAX_CERTIFICATE_DER_BYTES,
)

FINGERPRINT_OPTION = "server_certificate_sha256"  # 服务端证书指纹配置项


@dataclass(frozen=True)
class ClientIdentity:
    """采集进程的 OPC UA 应用身份。"""

    certificate: bytes
    private_key: bytes = field(repr=False)
    application_uri: str


def fingerprint_of(connection: DriverConnection) -> str | None:
    """校验通道与用户认证组合，返回配置的叶证书指纹。Args: connection。"""
    mode = connection.options.get("security_mode", "None")
    policy = connection.options.get("security_policy", "None")
    if (mode, policy) == ("None", "None"):
        return None
    if (mode, policy) != ("SignAndEncrypt", "Basic256Sha256"):
        raise UnsupportedSecurity(
            "安全模式和策略须同时为 None，"
            "或使用 Basic256Sha256 + SignAndEncrypt"
        )
    endpoint = urlsplit(connection.endpoint)
    if endpoint.scheme != "opc.tcp" or endpoint.hostname is None:
        raise UnsupportedSecurity("加密采集须使用 opc.tcp 格式的 Endpoint")
    if any(
        value is not None
        for value in (
            connection.username,
            connection.password,
            endpoint.username,
            endpoint.password,
        )
    ):
        raise UnsupportedSecurity("加密采集使用 Anonymous，请清除账户和口令")
    normalized = (
        connection.options.get(FINGERPRINT_OPTION, "")
        .strip()
        .replace(":", "")
        .lower()
    )
    if re.fullmatch(r"[0-9a-f]{64}", normalized) is None:
        raise UnsupportedSecurity(
            "请填写服务端证书的 SHA-256 指纹（64 位十六进制）"
        )
    return normalized


def validate_pki_directory(directory: Path) -> None:
    """启动时核验现有身份或首次签发所需的目录权限。Args: directory。"""
    existing = existing_identity_directory(directory)
    if existing is not None:
        _read_identity(existing, should_check_dates=existing == directory)
    elif not os.access(directory, os.W_OK | os.X_OK):
        raise UnsupportedSecurity(
            "COLLECT_OPCUA_PKI_DIR 不可写，请挂载配对的 "
            "client.der 和 client.key.pem"
        )


def load_identity(directory: Path | None) -> ClientIdentity:
    """仅加载采集器已配置的身份。Args: directory。"""
    return _read_identity(require_identity_directory(directory))


def _read_identity(
    directory: Path, *, should_check_dates: bool = True
) -> ClientIdentity:
    """校验采集器应用证书与私钥。Args: directory, should_check_dates。"""
    certificate = _read(
        directory / CERTIFICATE_FILE, "采集器应用证书 client.der"
    )
    private_key = _read(
        directory / PRIVATE_KEY_FILE, "采集器应用私钥 client.key.pem"
    )
    parsed = _certificate(
        certificate, "采集器应用证书", should_check_dates=should_check_dates
    )
    uris = _san(parsed).get_values_for_type(x509.UniformResourceIdentifier)
    if len(uris) != 1 or not uris[0]:
        raise UnsupportedSecurity("采集器应用证书须含一个 Application URI")
    try:
        key = load_pem_private_key(private_key, password=None)
    except (ValueError, TypeError, UnsupportedAlgorithm):
        raise UnsupportedSecurity(
            "采集器应用私钥须为未加密的 RSA PEM 文件"
        ) from None
    public_key = parsed.public_key()
    if (
        not isinstance(key, rsa.RSAPrivateKey)
        or not isinstance(public_key, rsa.RSAPublicKey)
        or key.key_size < MIN_RSA_BITS
        or key.public_key().public_numbers() != public_key.public_numbers()
    ):
        raise UnsupportedSecurity(
            "采集器应用证书与 RSA 私钥须配对且至少为 2048 位"
        )
    return ClientIdentity(certificate, private_key, uris[0])


def _read(path: Path, description: str) -> bytes:
    """读取证书或私钥文件内容。

    Args: path, description。
    """
    try:
        return path.read_bytes()
    except OSError:
        raise UnsupportedSecurity(
            f"无法读取{description}，请检查采集器证书挂载"
        ) from None


def _certificate(
    data: bytes, description: str, *, should_check_dates: bool = True
) -> x509.Certificate:
    """解析并校验单张应用证书。

    Args: data, description, should_check_dates。
    """
    try:
        certificate = x509.load_der_x509_certificate(data)
    except ValueError:
        raise UnsupportedSecurity(
            f"{description}须为单张 DER 格式的应用证书"
        ) from None
    if should_check_dates and (
        not certificate.not_valid_before_utc
        <= datetime.now(UTC)
        <= certificate.not_valid_after_utc
    ):
        raise UnsupportedSecurity(f"{description}不在有效期内")
    return certificate


def _san(certificate: x509.Certificate) -> x509.SubjectAlternativeName:
    """提取证书的主题备用名称扩展。

    Args: certificate。
    """
    try:
        return certificate.extensions.get_extension_for_class(
            x509.SubjectAlternativeName
        ).value
    except x509.ExtensionNotFound:
        raise UnsupportedSecurity(
            "应用证书缺少 Subject Alternative Name"
        ) from None


def _server_certificate(
    directory: Path | None,
    fingerprint: str,
    hostname: str,
    certificate_der: str | None,
) -> tuple[bytes, str]:
    """加载并校验可信服务端证书及应用 URI。

    Args: directory, fingerprint, hostname, certificate_der。
    """
    if certificate_der is None:
        if directory is None:
            raise UnsupportedSecurity(
                "请确认并保存服务端证书，或通过 COLLECT_OPCUA_PKI_DIR "
                "挂载已核验的服务端证书"
            )
        certificate = _read(
            directory / "trusted" / f"{fingerprint}.der",
            "数据源的可信服务端证书",
        )
    else:
        certificate = _decode_certificate(certificate_der)
    if sha256(certificate).hexdigest() != fingerprint:
        raise UnsupportedSecurity(
            "可信服务端证书与数据源配置的 SHA-256 指纹不一致"
        )
    return certificate, validate_server_certificate(certificate, hostname)


def _decode_certificate(encoded: str) -> bytes:
    """解码并校验服务端证书字节长度。

    Args: encoded。
    """
    if len(encoded) > MAX_CERTIFICATE_BASE64_CHARS:
        raise UnsupportedSecurity("已确认的服务端证书超过大小上限")
    try:
        certificate = b64decode(encoded, validate=True)
    except (Base64Error, ValueError):
        raise UnsupportedSecurity("已确认的服务端证书编码无效") from None
    if len(certificate) > MAX_CERTIFICATE_DER_BYTES:
        raise UnsupportedSecurity("已确认的服务端证书超过大小上限")
    return certificate


def validate_server_certificate(
    certificate: bytes, hostname: str, application_uri: str | None = None
) -> str:
    """验证端点证书并返回应用 URI。

    Args: certificate, hostname, application_uri。
    """
    parsed = _certificate(certificate, "服务端应用证书")
    names = _san(parsed)
    try:
        address = ip_address(hostname)
    except ValueError:
        matches = any(
            name.casefold() == hostname.casefold()
            for name in names.get_values_for_type(x509.DNSName)
        )
    else:
        matches = address in names.get_values_for_type(x509.IPAddress)
    if not matches:
        raise UnsupportedSecurity("Endpoint 主机名与可信服务端证书不一致")
    uris = names.get_values_for_type(x509.UniformResourceIdentifier)
    if len(uris) != 1 or not uris[0]:
        raise UnsupportedSecurity("服务端应用证书须含一个 Application URI")
    if application_uri is not None and application_uri != uris[0]:
        raise UnsupportedSecurity("Endpoint Application URI 与服务端证书不一致")
    return uris[0]


class _SessionClient(Protocol):
    """定义创建会话的最小客户端协议。"""

    async def create_session(
        self, parameters: ua.CreateSessionParameters
    ) -> ua.CreateSessionResult:
        """发起会话创建请求。Args: parameters。"""
        ...


def _use_server_uri(client: Client, server_uri: str) -> None:
    """让会话请求使用可信证书中的 URI。Args: client, server_uri。"""
    session = cast(_SessionClient, client.uaclient)
    create_session = session.create_session

    async def create_with_uri(
        parameters: ua.CreateSessionParameters,
    ) -> ua.CreateSessionResult:
        """覆盖请求中的服务端应用 URI。Args: parameters。"""
        parameters.ServerUri = ua.String(server_uri)
        return await create_session(parameters)

    session.create_session = create_with_uri


async def open_secure_session(
    client: Client,
    connection: DriverConnection,
    directory: Path | None,
    fingerprint: str,
) -> None:
    """加密握手被拒时提供本次使用的客户端公钥证书指纹。

    Args: client, connection, directory, fingerprint。
    """
    prepare = partial(
        configure_security,
        directory=directory,
        fingerprint=fingerprint,
        certificate_der=connection.options.get(CERTIFICATE_DER_OPTION),
    )
    try:
        await open_session(client, connection.timeouts, prepare=prepare)
    except (BadCertificateUntrusted, BadSecurityChecksFailed) as error:
        certificate = client.security_policy.host_certificate
        if not certificate:
            raise
        raise SecureChannelRejected(
            f"{type(error).__name__}，请核对服务端信任列表中的采集器"
            f"应用证书（SHA-256 {sha256(certificate).hexdigest()}）及安全策略"
        ) from None


async def configure_security(
    client: Client,
    directory: Path | None,
    fingerprint: str,
    certificate_der: str | None = None,
) -> None:
    """在建连前装配应用身份和可信服务端证书。

    Args: client, directory, fingerprint, certificate_der。
    """
    server_cert, server_uri = await asyncio.to_thread(
        _server_certificate,
        directory,
        fingerprint,
        client.server_url.hostname or "",
        certificate_der,
    )
    identity = await asyncio.to_thread(load_identity, directory)
    client.name = APPLICATION_NAME
    client.description = APPLICATION_NAME
    client.application_uri = identity.application_uri
    client.certificate_validator = CertificateValidator(
        CertificateValidatorOptions.BASIC_VALIDATION
        | CertificateValidatorOptions.PEER_SERVER
    )
    await client.set_security(
        SecurityPolicyBasic256Sha256,
        identity.certificate,
        CertProperties(identity.private_key, extension="pem"),
        server_certificate=server_cert,
        mode=ua.MessageSecurityMode.SignAndEncrypt,
    )
    _use_server_uri(client, server_uri)

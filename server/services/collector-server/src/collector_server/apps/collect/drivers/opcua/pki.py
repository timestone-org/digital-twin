"""提供采集器 OPC UA 客户端证书的读取、签发与换证能力。"""

import json
import os
import re
import socket
from base64 import b64encode
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from collector_server.apps.collect.drivers.opcua.mapping import (
    UnsupportedSecurity,
)
from collector_server.apps.collect.errors import CollectError
from collectwire.commands import (
    REASON_CERTIFICATE_CHANGED,
    REASON_CERTIFICATE_EXTERNAL,
)
from collectwire.opcua import (
    MAX_CERTIFICATE_DER_BYTES,
    ClientCertificateIssue,
    ClientCertificateReply,
)
from lib.logging import get_logger
from lib.utils.timeutils import format_rfc3339

_logger = get_logger("collect.driver.opcua")

APPLICATION_NAME = "DigitalTwin Collector"  # 客户端证书应用名
MIN_RSA_BITS = 2048  # RSA 私钥最小位数
CERTIFICATE_DAYS = 365  # 自签证书有效天数
CERTIFICATE_FILE = "client.der"  # 客户端证书文件名
PRIVATE_KEY_FILE = "client.key.pem"  # 客户端私钥文件名
GENERATED_DIR = "generated"  # 自动签发证书子目录名


class CertificateChanged(CollectError):
    """操作基于过时的客户端证书。"""

    reason = REASON_CERTIFICATE_CHANGED


class ExternalCertificate(CollectError):
    """部署挂载的身份不由采集器管理。"""

    reason = REASON_CERTIFICATE_EXTERNAL


def _has_identity_files(directory: Path) -> bool:
    """目录内是否已有证书或私钥文件（残缺身份保留，不静默覆盖）。

    Args: directory。
    """
    return any(
        (directory / name).exists(follow_symlinks=False)
        for name in (CERTIFICATE_FILE, PRIVATE_KEY_FILE)
    )


def _is_real_dir(path: Path) -> bool:
    """确认路径存在且是非符号链接目录。Args: path。"""
    return (
        path.exists(follow_symlinks=False)
        and not path.is_symlink()
        and path.is_dir()
    )


def existing_identity_directory(directory: Path) -> Path | None:
    """优先手工身份，其次是含身份文件的最新版本目录；空 generated 给 None。

    Args: directory。
    """
    if _has_identity_files(directory):
        return directory
    generated = directory / GENERATED_DIR
    if not _is_real_dir(generated):
        return None
    versions = [
        path
        for path in generated.iterdir()
        if _is_real_dir(path)
        and re.fullmatch(r"v-[0-9]{8}", path.name)
        and _has_identity_files(path)
    ]
    if versions:
        return max(versions)
    if _has_identity_files(generated):
        return generated
    return None


def _default_directory() -> Path:
    """返回默认客户端证书存储目录。"""
    return Path.home() / ".digitaltwin" / "collector-opcua-pki"


def require_identity_directory(directory: Path | None) -> Path:
    """解析并返回已存在的客户端身份目录。Args: directory。"""
    existing = existing_identity_directory(directory or _default_directory())
    if existing is None:
        raise UnsupportedSecurity(
            "请先在 OPC UA 采集页的「客户端证书」中创建客户端证书，"
            "或通过 COLLECT_OPCUA_PKI_DIR 挂载已有证书"
        )
    return existing


def _public_certificate(existing: Path) -> x509.Certificate:
    """读取并解析指定目录下的客户端公钥证书。Args: existing。"""
    try:
        with (existing / CERTIFICATE_FILE).open("rb") as stream:
            raw = stream.read(MAX_CERTIFICATE_DER_BYTES + 1)
    except OSError:
        raise UnsupportedSecurity(
            "无法读取采集器应用证书 client.der，请检查采集器证书挂载"
        ) from None
    if len(raw) > MAX_CERTIFICATE_DER_BYTES:
        raise UnsupportedSecurity("采集器应用证书超过大小上限")
    return x509.load_der_x509_certificate(raw)


def _reply(der: bytes, can_replace: bool) -> ClientCertificateReply:
    """构造客户端证书查询响应。Args: der, can_replace。"""
    return ClientCertificateReply(
        certificate_der=b64encode(der).decode("ascii"),
        can_replace=can_replace,
    )


def read_client_certificate(directory: Path | None) -> ClientCertificateReply:
    """读取当前公钥及其更换权限。Args: directory。"""
    root = directory or _default_directory()
    existing = existing_identity_directory(root)
    if existing is None:
        return ClientCertificateReply(certificate_der=None)
    cert = _public_certificate(existing)
    return _reply(
        cert.public_bytes(serialization.Encoding.DER),
        existing != root and os.access(root / GENERATED_DIR, os.W_OK | os.X_OK),
    )


def _target(root: Path, request: ClientCertificateIssue) -> tuple[Path, str]:
    """核对正在更换的版本并保留 Application URI。Args: root, request。"""
    existing = existing_identity_directory(root)
    generated = root / GENERATED_DIR
    if existing is None:
        if request.expected_sha256 is not None:
            raise CertificateChanged
        if generated.exists(follow_symlinks=False):
            if not _is_real_dir(generated) or not os.access(
                generated, os.W_OK | os.X_OK
            ):
                raise ExternalCertificate
            return generated / "v-00000001", f"urn:uuid:{uuid4()}"
        return generated, f"urn:uuid:{uuid4()}"
    if existing == root or not os.access(generated, os.W_OK | os.X_OK):
        raise ExternalCertificate
    if request.expected_sha256 is None:
        raise CertificateChanged
    current = _public_certificate(existing)
    if current.fingerprint(hashes.SHA256()).hex() != request.expected_sha256:
        raise CertificateChanged
    names = current.extensions.get_extension_for_class(
        x509.SubjectAlternativeName
    )
    uris = names.value.get_values_for_type(x509.UniformResourceIdentifier)
    if (
        len(uris) != 1
        or not uris[0]
        or not (existing / PRIVATE_KEY_FILE).is_file()
    ):
        raise UnsupportedSecurity("采集器应用身份不完整")
    version = 0 if existing == generated else int(existing.name[2:])
    return generated / f"v-{version+1:08d}", uris[0]


def issue_client_certificate(
    directory: Path | None, request: ClientCertificateIssue
) -> ClientCertificateReply:
    """显式签发并原子发布一套客户端身份和签发记录。Args: directory, request。"""
    root = directory or _default_directory()
    if directory is None and request.expected_sha256 is None:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
    target, uri = _target(root, request)
    with TemporaryDirectory(dir=target.parent, prefix=".client-") as staging:
        candidate = Path(staging)
        der = _stage_identity(candidate, uri, request)
        try:
            candidate.rename(target)
        except OSError:
            if target.exists(follow_symlinks=False):
                raise CertificateChanged from None
            raise
    _logger.info(
        "opcua_client_certificate_issued",
        "采集器已签发 OPC UA 客户端应用证书",
        actor_id=str(request.actor_id),
        previous_sha256=request.expected_sha256,
        fingerprint_sha256=sha256(der).hexdigest(),
    )
    return _reply(der, True)


def _stage_identity(
    candidate: Path, uri: str, request: ClientCertificateIssue
) -> bytes:
    """写齐身份文件和审计记录。Args: candidate, uri, request。"""
    key = rsa.generate_private_key(public_exponent=65537, key_size=MIN_RSA_BITS)
    der = _sign(key, uri).public_bytes(serialization.Encoding.DER)
    private_key = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    record = {
        "issued_at": format_rfc3339(datetime.now(UTC)),
        "actor_id": str(request.actor_id),
        "previous_sha256": request.expected_sha256,
        "sha256": sha256(der).hexdigest(),
    }
    _write(candidate / PRIVATE_KEY_FILE, private_key)
    _write(candidate / CERTIFICATE_FILE, der)
    _write(candidate / "issuance.json", json.dumps(record).encode())
    return der


def _write(path: Path, data: bytes) -> None:
    """创建仅属主可读写的身份文件。Args: path, data。"""
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())


def _sign(key: rsa.RSAPrivateKey, uri: str) -> x509.Certificate:
    """签发符合 OPC UA Part 6 §6.2.2 的客户端应用证书。Args: key, uri。"""
    subject = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, APPLICATION_NAME),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "DigitalTwin"),
        ]
    )
    names = x509.SubjectAlternativeName(
        [
            x509.UniformResourceIdentifier(uri),
            x509.DNSName(socket.gethostname().encode("idna").decode("ascii")),
        ]
    )
    now = datetime.now(UTC)
    public_key = key.public_key()
    return (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(public_key)
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=CERTIFICATE_DAYS))
        .add_extension(names, critical=False)
        .add_extension(
            x509.BasicConstraints(ca=False, path_length=None), critical=True
        )
        .add_extension(_key_usage(), critical=True)
        .add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]),
            critical=False,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(public_key),
            critical=False,
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(public_key),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )


def _key_usage() -> x509.KeyUsage:
    """自签 RSA 应用证书需要签发自身的权限。"""
    return x509.KeyUsage(
        digital_signature=True,
        content_commitment=True,
        key_encipherment=True,
        data_encipherment=True,
        key_agreement=False,
        key_cert_sign=True,
        crl_sign=False,
        encipher_only=False,
        decipher_only=False,
    )

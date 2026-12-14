"""采集器应用身份的选择与首次自签，见采集 ADR-0001。"""

import os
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
from collectwire.opcua import MAX_CERTIFICATE_DER_BYTES, ClientCertificateReply
from lib.logging import get_logger

_logger = get_logger("collect.driver.opcua")

APPLICATION_NAME = "DigitalTwin Collector"
MIN_RSA_BITS = 2048
CERTIFICATE_DAYS = 365
CERTIFICATE_FILE = "client.der"
PRIVATE_KEY_FILE = "client.key.pem"
GENERATED_DIR = "generated"


def existing_identity_directory(directory: Path) -> Path | None:
    """优先选择手工身份，残缺的文件交给加载器报错。Args: directory。"""
    for name in (CERTIFICATE_FILE, PRIVATE_KEY_FILE):
        if (directory / name).exists(follow_symlinks=False):
            return directory
    generated = directory / GENERATED_DIR
    return generated if generated.exists(follow_symlinks=False) else None


def _default_directory() -> Path:
    return Path.home() / ".digitaltwin" / "collector-opcua-pki"


def read_client_certificate(directory: Path | None) -> ClientCertificateReply:
    """只读取已有的公钥证书，不签发、不连接现场。Args: directory。"""
    existing = existing_identity_directory(directory or _default_directory())
    if existing is None:
        return ClientCertificateReply(certificate_der=None)
    with (existing / CERTIFICATE_FILE).open("rb") as stream:
        raw = stream.read(MAX_CERTIFICATE_DER_BYTES + 1)
    if len(raw) > MAX_CERTIFICATE_DER_BYTES:
        raise UnsupportedSecurity("采集器应用证书超过大小上限")
    certificate = x509.load_der_x509_certificate(raw)
    der = certificate.public_bytes(serialization.Encoding.DER)
    return ClientCertificateReply(
        certificate_der=b64encode(der).decode("ascii")
    )


def ensure_identity_directory(directory: Path | None) -> Path:
    """仅在首次加密连接时创建本地应用身份。Args: directory。"""
    try:
        if directory is None:
            directory = _default_directory()
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        existing = existing_identity_directory(directory)
        if existing is not None:
            return existing
        return _publish_identity(directory)
    except (OSError, RuntimeError):
        raise UnsupportedSecurity(
            "无法创建采集器应用证书，请检查 COLLECT_OPCUA_PKI_DIR "
            "的读写权限，或挂载配对的 client.der 和 client.key.pem"
        ) from None


def _publish_identity(directory: Path) -> Path:
    """将证书和私钥作为一套身份原子发布。Args: directory。"""
    target = directory / GENERATED_DIR
    with TemporaryDirectory(dir=directory, prefix=".client-") as staging:
        key = rsa.generate_private_key(
            public_exponent=65537, key_size=MIN_RSA_BITS
        )
        certificate = _sign(key).public_bytes(serialization.Encoding.DER)
        private_key = key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        _write(Path(staging) / PRIVATE_KEY_FILE, private_key)
        _write(Path(staging) / CERTIFICATE_FILE, certificate)
        try:
            # ⚠ 并发首连时，目录改名不能替换另一进程已发布的非空目录。
            Path(staging).rename(target)
        except OSError:
            if not target.is_dir():
                raise
            return target
    _logger.info(
        "opcua_client_certificate_created",
        "采集器已生成 OPC UA 客户端应用证书",
        fingerprint_sha256=sha256(certificate).hexdigest(),
    )
    return target


def _write(path: Path, data: bytes) -> None:
    """创建仅属主可读写的身份文件。Args: path, data。"""
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())


def _sign(key: rsa.RSAPrivateKey) -> x509.Certificate:
    """签发符合 OPC UA Part 6 §6.2.2 的客户端应用证书。Args: key。"""
    subject = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, APPLICATION_NAME),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "DigitalTwin"),
        ]
    )
    names = x509.SubjectAlternativeName(
        [
            x509.UniformResourceIdentifier(f"urn:uuid:{uuid4()}"),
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

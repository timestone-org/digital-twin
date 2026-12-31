"""管理实例服务器证书与私钥的生成、存储、读取与清理。"""

import asyncio
import hashlib
import os
from dataclasses import dataclass
from datetime import datetime, timedelta
from ipaddress import ip_address
from pathlib import Path
from uuid import UUID

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from lib.utils.timeutils import Clock, to_utc, utcnow

KEY_SIZE_BITS = 2048  # RSA 密钥长度（位）
PUBLIC_EXPONENT = 65537  # RSA 公钥指数
KEY_FILE_MODE = 0o600  # 私钥文件权限
PKI_DIR_MODE = 0o700  # 证书目录权限
CERT_FILE_MODE = 0o644  # 证书文件权限
TEMP_SUFFIX = ".tmp"  # 临时文件后缀


@dataclass(frozen=True)
class CertificateMaterial:
    """描述服务器证书路径、指纹、主体与有效期信息，不含私钥内容。"""

    certificate_path: Path
    private_key_path: Path
    fingerprint_sha256: str
    subject: str
    not_valid_after: datetime


def _public_der(path: Path) -> bytes:
    """读取并返回证书文件的规范 DER 字节串。Args: path。"""
    certificate = x509.load_der_x509_certificate(path.read_bytes())
    return certificate.public_bytes(serialization.Encoding.DER)


class PkiStore:
    """按实例管理服务器证书与私钥文件。"""

    def __init__(
        self,
        directory: Path,
        *,
        valid_days: int,
        advertised_host: str | None = None,
        clock: Clock = utcnow,
    ) -> None:
        """初始化证书存储目录、有效期与时钟。

        Args: directory, valid_days, advertised_host, clock。
        """
        self._directory = directory
        self._valid_days = valid_days
        self._advertised_host = advertised_host
        self._clock = clock

    def certificate_path(self, instance_id: UUID) -> Path:
        """返回指定实例的证书文件路径。Args: instance_id。"""
        return self._directory / f"{instance_id}.der"

    def private_key_path(self, instance_id: UUID) -> Path:
        """返回指定实例的私钥文件路径。Args: instance_id。"""
        return self._directory / f"{instance_id}.key.pem"

    async def ensure(
        self, instance_id: UUID, *, application_uri: str, hostname: str
    ) -> CertificateMaterial:
        """获取指定实例的证书材料，不存在时自动签发。

        Args: instance_id, application_uri, hostname。
        """
        existing = await self.material(instance_id)
        if existing is not None:
            return existing
        return await asyncio.to_thread(
            self._generate, instance_id, application_uri, hostname
        )

    async def read_certificate_der(self, instance_id: UUID) -> bytes:
        """异步读取指定实例的公开证书内容。Args: instance_id。"""
        return await asyncio.to_thread(
            _public_der, self.certificate_path(instance_id)
        )

    async def remove(self, instance_id: UUID) -> None:
        """删除指定实例的证书、私钥及相关临时文件。Args: instance_id。"""
        await asyncio.to_thread(self._remove_files, instance_id)

    def _remove_files(self, instance_id: UUID) -> None:
        """删除指定实例关联的证书与私钥文件。Args: instance_id。"""
        cert = self.certificate_path(instance_id)
        key = self.private_key_path(instance_id)
        for path in (
            cert,
            key,
            cert.with_name(f"{cert.name}{TEMP_SUFFIX}"),
            key.with_name(f"{key.name}{TEMP_SUFFIX}"),
        ):
            path.unlink(missing_ok=True)

    async def material(self, instance_id: UUID) -> CertificateMaterial | None:
        """读取指定实例现有证书的元信息，不存在时返回空。Args: instance_id。"""
        return await asyncio.to_thread(self._read, instance_id)

    def _read(self, instance_id: UUID) -> CertificateMaterial | None:
        """从存储目录读取指定实例的证书元信息。Args: instance_id。"""
        certificate_path = self.certificate_path(instance_id)
        private_key_path = self.private_key_path(instance_id)
        if not certificate_path.is_file() or not private_key_path.is_file():
            return None
        certificate = x509.load_der_x509_certificate(
            certificate_path.read_bytes()
        )
        return self._describe(certificate, instance_id)

    def _describe(
        self, certificate: x509.Certificate, instance_id: UUID
    ) -> CertificateMaterial:
        """提取证书对应的对外元信息。Args: certificate, instance_id。"""
        return CertificateMaterial(
            certificate_path=self.certificate_path(instance_id),
            private_key_path=self.private_key_path(instance_id),
            fingerprint_sha256=fingerprint_of(
                certificate.public_bytes(serialization.Encoding.DER)
            ),
            subject=certificate.subject.rfc4514_string(),
            not_valid_after=to_utc(certificate.not_valid_after_utc),
        )

    def _generate(
        self, instance_id: UUID, application_uri: str, hostname: str
    ) -> CertificateMaterial:
        """为指定实例自签发证书与私钥并持久化。

        Args: instance_id, application_uri, hostname。
        """
        self._directory.mkdir(parents=True, exist_ok=True, mode=PKI_DIR_MODE)
        key = rsa.generate_private_key(
            public_exponent=PUBLIC_EXPONENT, key_size=KEY_SIZE_BITS
        )
        certificate = self._sign(key, instance_id, application_uri, hostname)
        self._write(instance_id, key, certificate)
        return self._describe(certificate, instance_id)

    def _sign(
        self,
        key: rsa.RSAPrivateKey,
        instance_id: UUID,
        application_uri: str,
        hostname: str,
    ) -> x509.Certificate:
        """签发实例应用证书。

        Args: key, instance_id, application_uri, hostname。
        """
        subject = x509.Name(
            [
                x509.NameAttribute(NameOID.COMMON_NAME, f"opcua-{instance_id}"),
                x509.NameAttribute(NameOID.ORGANIZATION_NAME, "DigitalTwin"),
            ]
        )
        issued_at = to_utc(self._clock())
        return (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(issued_at - timedelta(days=1))
            .not_valid_after(issued_at + timedelta(days=self._valid_days))
            .add_extension(
                x509.BasicConstraints(ca=False, path_length=None), critical=True
            )
            .add_extension(_key_usage(), critical=True)
            .add_extension(_extended_key_usage(), critical=False)
            .add_extension(
                _subject_alt_names(
                    application_uri, hostname, self._advertised_host
                ),
                critical=False,
            )
            .sign(key, hashes.SHA256())
        )

    def _write(
        self,
        instance_id: UUID,
        key: rsa.RSAPrivateKey,
        certificate: x509.Certificate,
    ) -> None:
        """将私钥与证书持久化到存储目录。

        Args: instance_id, key, certificate。
        """
        _write_atomic(
            self.private_key_path(instance_id),
            key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            ),
            mode=KEY_FILE_MODE,
        )
        _write_atomic(
            self.certificate_path(instance_id),
            certificate.public_bytes(serialization.Encoding.DER),
            mode=CERT_FILE_MODE,
        )


def _write_atomic(path: Path, data: bytes, *, mode: int) -> None:
    """将字节数据原子写入指定路径并应用文件权限。Args: path, data, mode。"""
    temporary = path.with_name(f"{path.name}{TEMP_SUFFIX}")
    temporary.unlink(missing_ok=True)
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def _key_usage() -> x509.KeyUsage:
    """返回应用实例证书所需的密钥用途扩展。"""
    return x509.KeyUsage(
        digital_signature=True,
        content_commitment=True,
        key_encipherment=True,
        data_encipherment=True,
        key_agreement=False,
        key_cert_sign=False,
        crl_sign=False,
        encipher_only=False,
        decipher_only=False,
    )


def _extended_key_usage() -> x509.ExtendedKeyUsage:
    """返回包含服务端与客户端认证的扩展密钥用途。"""
    return x509.ExtendedKeyUsage(
        [ExtendedKeyUsageOID.SERVER_AUTH, ExtendedKeyUsageOID.CLIENT_AUTH]
    )


def _san_dns_name(host: str) -> str | None:
    """将主机名规范化为合法的 DNS 名称，无效时返回空。Args: host。"""
    stripped = host.strip().removesuffix(".")
    if not stripped:
        return None
    try:
        encoded = stripped.encode("idna").decode("ascii")
        x509.DNSName(encoded)
    except (UnicodeError, ValueError):
        return None
    return encoded


def _subject_alt_names(
    application_uri: str, hostname: str, advertised_host: str | None
) -> x509.SubjectAlternativeName:
    """构造包含应用 URI、DNS 名与 IP 的主题备用名扩展。

    Args: application_uri, hostname, advertised_host。
    """
    names: list[x509.GeneralName] = [
        x509.UniformResourceIdentifier(application_uri),
    ]
    seen_dns: set[str] = set()
    seen_ips: set[str] = set()
    for candidate in (hostname, advertised_host):
        if candidate is None:
            continue
        try:
            ip = ip_address(candidate)
        except ValueError:
            dns = _san_dns_name(candidate)
            if dns is not None and dns.casefold() not in seen_dns:
                seen_dns.add(dns.casefold())
                names.append(x509.DNSName(dns))
        else:
            key = str(ip)
            if key not in seen_ips:
                seen_ips.add(key)
                names.append(x509.IPAddress(ip))
    return x509.SubjectAlternativeName(names)


def fingerprint_of(der: bytes) -> str:
    """计算 DER 证书的 SHA-256 十六进制指纹。Args: der。"""
    return hashlib.sha256(der).hexdigest()

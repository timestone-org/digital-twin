"""验证加密 OPC UA 通道、匿名会话及双向应用证书信任。"""

import asyncio
import os
import sys
from base64 import b64decode
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from ipaddress import IPv4Address
from pathlib import Path
from uuid import UUID

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    PointSpec,
)
from collector_server.apps.collect.drivers.opcua.discovery import (
    discover_certificate,
)
from collector_server.apps.collect.drivers.opcua.mapping import (
    UnsupportedSecurity,
)
from collector_server.apps.collect.drivers.opcua.pki import (
    issue_client_certificate,
)
from collector_server.apps.collect.drivers.opcua.security import (
    validate_server_certificate,
)
from collector_server.apps.collect.drivers.registry import create_driver
from collector_server.apps.collect.errors import CollectError
from collector_server.apps.collect.runtime.sink import ValueBuffer
from collector_server.settings import Settings
from collectwire.opcua import CertificateDiscoveryIn, ClientCertificateIssue

# 本地测试用加密 OPC UA 服务启动脚本
SERVER = """
import asyncio
import sys
from pathlib import Path

from asyncua import Server, ua
from asyncua.common.utils import ServiceError
from asyncua.server.internal_session import InternalSession
from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding


create_session = InternalSession.create_session


async def require_server_uri(self, params, sockname=None):
    if params.ServerUri != 'urn:test:aveva':
        raise ServiceError(ua.StatusCodes.BadServerUriInvalid)
    return await create_session(self, params, sockname)


async def main():
    endpoint, directory = sys.argv[1:]
    root = Path(directory)
    trusted_client = root / 'client.der'

    async def validate_client(cert, application):
        received = cert.public_bytes(Encoding.DER)
        if received != trusted_client.read_bytes():
            (root / 'rejected.der').write_bytes(received)
            if (root / 'generic-error').exists():
                raise ServiceError(ua.StatusCodes.BadSecurityChecksFailed)
            raise ServiceError(ua.StatusCodes.BadCertificateUntrusted)
        uris = cert.extensions.get_extension_for_class(
            x509.SubjectAlternativeName
        ).value.get_values_for_type(x509.UniformResourceIdentifier)
        if uris != [application.ApplicationUri]:
            raise ServiceError(ua.StatusCodes.BadCertificateUriInvalid)
        (root / 'client-connected').touch()

    InternalSession.create_session = require_server_uri
    server = Server()
    await server.init()
    await server.set_application_uri('urn:test:aveva')
    server.set_endpoint(endpoint)
    await server.load_certificate(root / 'server.der')
    await server.load_private_key(root / 'server.key.pem')
    server.set_security_policy([ua.SecurityPolicyType.Basic256Sha256_SignAndEncrypt])
    server.set_identity_tokens([ua.AnonymousIdentityToken])
    server.set_certificate_validator(validate_client)
    ns = await server.register_namespace('urn:test:points')
    await server.nodes.objects.add_variable(
        ua.NodeId('value', ns), 'value', 42.0
    )
    async with server:
        print('READY', flush=True)
        await asyncio.Event().wait()


asyncio.run(main())
"""


@dataclass(frozen=True)
class SecureEndpoint:
    """封装本地加密测试端点的地址、目录与证书指纹。"""

    url: str
    pki: Path
    fingerprint: str

    def connection(self, **options: str) -> DriverConnection:
        """构造启用加密模式的驱动连接配置。

        Args: **options。
        """
        return DriverConnection(
            endpoint=self.url,
            options={
                "security_mode": "SignAndEncrypt",
                "security_policy": "Basic256Sha256",
                "server_certificate_sha256": self.fingerprint,
                **options,
            },
        )


def _identity(name: str, path: Path, *uris: str) -> bytes:
    """生成并保存测试用自签名证书与私钥。

    Args: name, path, *uris。
    """
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = datetime.now(UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName(
                [
                    *(x509.UniformResourceIdentifier(uri) for uri in uris),
                    x509.IPAddress(IPv4Address("127.0.0.1")),
                ]
            ),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    (path / f"{name}.key.pem").write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    data = cert.public_bytes(serialization.Encoding.DER)
    (path / f"{name}.der").write_bytes(data)
    return data


@pytest.mark.parametrize(
    "uris",
    [(), ("urn:test:aveva", "urn:test:other")],
    ids=["missing", "ambiguous"],
)
def test_server_certificate_requires_one_application_uri(
    tmp_path: Path, uris: tuple[str, ...]
) -> None:
    """验证服务端证书必须包含唯一的 Application URI。

    Args: tmp_path, uris。
    """
    certificate = _identity("server", tmp_path, *uris)
    for advertised_uri in (None, "urn:test:aveva"):
        with pytest.raises(
            UnsupportedSecurity, match="须含一个 Application URI"
        ):
            validate_server_certificate(
                certificate, "127.0.0.1", advertised_uri
            )


@pytest.fixture
async def secure_endpoint(
    tmp_path: Path, unused_tcp_port: int
) -> AsyncIterator[SecureEndpoint]:
    """启动要求双向证书信任的本地加密 OPC UA 测试服务。

    Args: tmp_path, unused_tcp_port。
    """
    _identity("client", tmp_path, "urn:test:collector")
    certificate = _identity("server", tmp_path, "urn:test:aveva")
    fingerprint = sha256(certificate).hexdigest()
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    (trusted / f"{fingerprint}.der").write_bytes(certificate)
    endpoint = f"opc.tcp://127.0.0.1:{unused_tcp_port}/secure-test"
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        SERVER,
        endpoint,
        str(tmp_path),
        env={
            name: value
            for name, value in os.environ.items()
            if not name.startswith(("COVERAGE_", "COV_CORE_"))
        },
        stdout=asyncio.subprocess.PIPE,
    )
    try:
        assert process.stdout is not None
        assert (
            await asyncio.wait_for(process.stdout.readline(), 20) == b"READY\n"
        )
        yield SecureEndpoint(endpoint, tmp_path, fingerprint)
    finally:
        if process.returncode is None:
            process.terminate()
            await asyncio.wait_for(process.wait(), 5)


async def test_secure_anonymous_collection_reconnects_and_reads(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证加密匿名采集可重连并持续读取与订阅点位。

    Args: secure_endpoint。
    """
    driver = create_driver(
        "opcua", secure_endpoint.connection(), opcua_pki_dir=secure_endpoint.pki
    )
    points = [PointSpec("value", "ns=2;s=value", 1000)]
    driver.load_points(points)
    for _ in range(2):
        try:
            await driver.connect()
            [sample] = await driver.read_many(["value"])
            assert sample[0] == 42.0
            buffer = ValueBuffer()
            subscribed = await driver.subscribe(points, buffer.record)
            assert subscribed.accepted == ("value",)
            assert buffer.swap()["value"][0] == 42.0
        finally:
            await driver.disconnect()


async def test_secure_collection_requires_a_matching_local_certificate(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证加密采集要求本地可信服务端证书存在且指纹一致。

    Args: secure_endpoint。
    """
    fingerprint = "0" * 64
    driver = create_driver(
        "opcua",
        secure_endpoint.connection(server_certificate_sha256=fingerprint),
        opcua_pki_dir=secure_endpoint.pki,
    )
    with pytest.raises(
        UnsupportedSecurity, match="无法读取数据源的可信服务端证书"
    ):
        await driver.connect()
    (secure_endpoint.pki / "trusted" / f"{fingerprint}.der").write_bytes(
        (secure_endpoint.pki / "server.der").read_bytes()
    )
    with pytest.raises(UnsupportedSecurity, match="指纹不一致"):
        await driver.connect()


async def test_secure_collection_rejects_a_different_peer_certificate(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证对端服务端证书与固定指纹不匹配时连接失败。

    Args: secure_endpoint。
    """
    another = _identity("other", secure_endpoint.pki, "urn:test:aveva")
    fingerprint = sha256(another).hexdigest()
    (secure_endpoint.pki / "trusted" / f"{fingerprint}.der").write_bytes(
        another
    )
    driver = create_driver(
        "opcua",
        secure_endpoint.connection(server_certificate_sha256=fingerprint),
        opcua_pki_dir=secure_endpoint.pki,
    )
    with pytest.raises(TimeoutError):
        await driver.connect()


@pytest.mark.parametrize(
    ("fingerprint", "username", "message"),
    [
        ("", None, "SHA-256 指纹"),
        ("0" * 64, "operator", "Anonymous"),
        ("0" * 64, None, "COLLECT_OPCUA_PKI_DIR"),
    ],
)
async def test_secure_collection_requires_anonymous_and_explicit_trust(
    fingerprint: str, username: str | None, message: str
) -> None:
    """验证加密采集拒绝缺失指纹、非匿名身份或未配置证书目录。

    Args: fingerprint, username, message。
    """
    driver = create_driver(
        "opcua",
        DriverConnection(
            endpoint="opc.tcp://localhost:4840",
            username=username,
            options={
                "security_mode": "SignAndEncrypt",
                "security_policy": "Basic256Sha256",
                "server_certificate_sha256": fingerprint,
            },
        ),
    )
    with pytest.raises(UnsupportedSecurity, match=message):
        await driver.connect()


async def test_secure_collection_checks_the_endpoint_hostname(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证加密采集会校验端点主机名与服务端证书匹配。

    Args: secure_endpoint。
    """
    connection = replace(
        secure_endpoint.connection(),
        endpoint=secure_endpoint.url.replace("127.0.0.1", "other.example"),
    )
    driver = create_driver(
        "opcua", connection, opcua_pki_dir=secure_endpoint.pki
    )
    with pytest.raises(
        UnsupportedSecurity, match="主机名与可信服务端证书不一致"
    ):
        await driver.connect()


def test_secure_pki_configuration_accepts_empty_or_valid_identity(
    settings: Settings, tmp_path: Path
) -> None:
    """验证证书目录配置仅接受空值或配对有效的客户端身份。

    Args: settings, tmp_path。
    """
    values = settings.model_dump()
    assert (
        Settings.model_validate({**values, "opcua_pki_dir": ""}).opcua_pki_dir
        is None
    )

    mounted = {**values, "opcua_pki_dir": tmp_path}
    assert Settings.model_validate(mounted).opcua_pki_dir == tmp_path
    assert not list(tmp_path.iterdir())
    (tmp_path / "trusted").mkdir()
    assert Settings.model_validate(mounted).opcua_pki_dir == tmp_path
    _identity("client", tmp_path, "urn:test:collector")
    assert Settings.model_validate(mounted).opcua_pki_dir == tmp_path

    _identity("other", tmp_path, "urn:test:other")
    (tmp_path / "client.key.pem").write_bytes(
        (tmp_path / "other.key.pem").read_bytes()
    )
    with pytest.raises(ValueError, match="证书与 RSA 私钥须配对"):
        Settings.model_validate(mounted)


async def test_discovered_certificate_enables_secure_connection(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证发现的服务端证书经下发确认后可建立加密连接。

    Args: secure_endpoint。
    """
    preview = await discover_certificate(
        CertificateDiscoveryIn(endpoint=secure_endpoint.url)
    )
    assert preview.sha256 == secure_endpoint.fingerprint
    assert preview.application_uri == "urn:test:aveva"
    assert not (secure_endpoint.pki / "client-connected").exists()

    (secure_endpoint.pki / "trusted" / f"{preview.sha256}.der").unlink()
    driver = create_driver(
        "opcua",
        secure_endpoint.connection(
            server_certificate_der=preview.certificate_der
        ),
        opcua_pki_dir=secure_endpoint.pki,
    )
    driver.load_points([PointSpec("value", "ns=2;s=value", 1000)])
    try:
        await driver.connect()
        assert (secure_endpoint.pki / "client-connected").exists()
        [sample] = await driver.read_many(["value"])
        assert sample[0] == 42.0
    finally:
        await driver.disconnect()

    wrong_pin = create_driver(
        "opcua",
        secure_endpoint.connection(
            server_certificate_der=preview.certificate_der,
            server_certificate_sha256="0" * 64,
        ),
        opcua_pki_dir=secure_endpoint.pki,
    )
    with pytest.raises(UnsupportedSecurity, match="指纹不一致"):
        await wrong_pin.connect()


async def test_encrypted_handshake_presents_and_reuses_generated_identity(
    secure_endpoint: SecureEndpoint, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证加密握手会使用并复用显式签发的客户端证书。

    Args: secure_endpoint, monkeypatch。
    """
    root = secure_endpoint.pki
    monkeypatch.setenv("HOME", str(root))
    monkeypatch.setenv("USERPROFILE", str(root))
    client_dir = root / ".digitaltwin" / "collector-opcua-pki"
    preview = await discover_certificate(
        CertificateDiscoveryIn(endpoint=secure_endpoint.url)
    )
    connection = secure_endpoint.connection(
        server_certificate_der=preview.certificate_der
    )
    assert not client_dir.exists()
    assert not (root / "rejected.der").exists()
    driver = create_driver("opcua", connection)
    with pytest.raises(UnsupportedSecurity, match="创建客户端证书"):
        await driver.connect()
    assert not client_dir.exists()
    await asyncio.to_thread(
        issue_client_certificate,
        None,
        ClientCertificateIssue(
            actor_id=UUID(int=1), confirmed=False, expected_sha256=None
        ),
    )
    with pytest.raises(CollectError, match="BadCertificateUntrusted") as error:
        await driver.connect()
    assert driver.classify_error(error.value) == "auth"
    received = (root / "rejected.der").read_bytes()
    assert received == (client_dir / "generated" / "client.der").read_bytes()
    assert sha256(received).hexdigest() in str(error.value)
    assert "PRIVATE KEY" not in str(error.value)
    assert not (root / "client-connected").exists()

    (root / "client.der").write_bytes(received)
    restarted = create_driver("opcua", connection)
    restarted.load_points([PointSpec("value", "ns=2;s=value", 1000)])
    try:
        await restarted.connect()
        [sample] = await restarted.read_many(["value"])
        assert sample[0] == 42.0
        assert (root / "client-connected").exists()
    finally:
        await restarted.disconnect()


def _trust_initial_client(directory: Path, trusted: Path) -> bytes:
    """签发初始客户端证书并写入服务端信任路径。

    Args: directory, trusted。
    """
    directory.mkdir()
    old = issue_client_certificate(
        directory,
        ClientCertificateIssue(
            actor_id=UUID(int=1), confirmed=False, expected_sha256=None
        ),
    )
    assert old.certificate_der
    der = b64decode(old.certificate_der)
    trusted.write_bytes(der)
    return der


async def test_rotation_preserves_session_but_requires_new_server_trust(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证证书轮换不影响当前会话但重连需服务端重新信任新证书。

    Args: secure_endpoint。
    """
    root = secure_endpoint.pki
    directory = root / "rotating"
    trusted = root / "client.der"
    original = await asyncio.to_thread(
        _trust_initial_client, directory, trusted
    )
    preview = await discover_certificate(
        CertificateDiscoveryIn(endpoint=secure_endpoint.url)
    )
    driver = create_driver(
        "opcua",
        secure_endpoint.connection(
            server_certificate_der=preview.certificate_der
        ),
        opcua_pki_dir=directory,
    )
    driver.load_points([PointSpec("value", "ns=2;s=value", 1000)])
    try:
        await driver.connect()
        change = ClientCertificateIssue(
            actor_id=UUID(int=1),
            confirmed=True,
            expected_sha256=sha256(original).hexdigest(),
        )
        new = await asyncio.to_thread(
            issue_client_certificate, directory, change
        )
        assert new.certificate_der
        assert b64decode(new.certificate_der) != original
        [sample] = await driver.read_many(["value"])
        assert sample[0] == 42.0
    finally:
        await driver.disconnect()
    with pytest.raises(CollectError, match="BadCertificateUntrusted"):
        await driver.connect()
    received = await asyncio.to_thread((root / "rejected.der").read_bytes)
    assert received == b64decode(new.certificate_der)
    await asyncio.to_thread(trusted.write_bytes, received)
    try:
        await driver.connect()
        [sample] = await driver.read_many(["value"])
        assert sample[0] == 42.0
    finally:
        await driver.disconnect()


async def test_manually_pinned_server_gets_explicitly_issued_client_certificate(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证手动固定服务端证书时会携带显式签发的客户端证书握手。

    Args: secure_endpoint。
    """
    root = secure_endpoint.pki
    directory = root / "collector"
    trusted = directory / "trusted"
    trusted.mkdir(parents=True)
    (trusted / f"{secure_endpoint.fingerprint}.der").write_bytes(
        (root / "server.der").read_bytes()
    )
    (root / "generic-error").touch()
    await asyncio.to_thread(
        issue_client_certificate,
        directory,
        ClientCertificateIssue(
            actor_id=UUID(int=1), confirmed=False, expected_sha256=None
        ),
    )
    driver = create_driver(
        "opcua", secure_endpoint.connection(), opcua_pki_dir=directory
    )
    with pytest.raises(CollectError, match="BadSecurityChecksFailed") as error:
        await driver.connect()
    received = (root / "rejected.der").read_bytes()
    assert received == (directory / "generated" / "client.der").read_bytes()
    assert sha256(received).hexdigest() in str(error.value)
    assert driver.classify_error(error.value) == "auth"


async def test_unverified_server_does_not_create_client_identity(
    secure_endpoint: SecureEndpoint,
) -> None:
    """验证服务端指纹校验失败时不会生成客户端身份文件。

    Args: secure_endpoint。
    """
    directory = secure_endpoint.pki / "empty"
    directory.mkdir()
    preview = await discover_certificate(
        CertificateDiscoveryIn(endpoint=secure_endpoint.url)
    )
    driver = create_driver(
        "opcua",
        secure_endpoint.connection(
            server_certificate_der=preview.certificate_der,
            server_certificate_sha256="0" * 64,
        ),
        opcua_pki_dir=directory,
    )
    with pytest.raises(UnsupportedSecurity, match="指纹不一致"):
        await driver.connect()
    assert not list(directory.iterdir())
    assert not (secure_endpoint.pki / "rejected.der").exists()

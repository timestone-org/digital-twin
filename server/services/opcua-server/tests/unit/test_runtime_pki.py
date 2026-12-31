"""验证服务器证书签发、复用、指纹校验、SAN 内容及私钥权限契约。"""

import os
import stat
from datetime import UTC, datetime
from ipaddress import ip_address
from pathlib import Path
from uuid import uuid4

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import serialization

from lib.testing import FrozenClock
from opcua_server.apps.instance.runtime.pki import (
    KEY_FILE_MODE,
    PkiStore,
    fingerprint_of,
)

APPLICATION_URI = "urn:digitaltwin:opcua:test"  # 测试应用 URI


def _store(directory: Path) -> PkiStore:
    """构造使用固定时钟的证书存储测试实例。Args: directory。"""
    return PkiStore(
        directory,
        valid_days=30,
        clock=FrozenClock(current=datetime(2026, 8, 12, tzinfo=UTC)),
    )


async def test_material_is_none_before_anything_is_generated(
    tmp_path: Path,
) -> None:
    """验证未签发时查询证书材料返回 None。Args: tmp_path。"""
    assert await _store(tmp_path).material(uuid4()) is None


async def test_ensure_creates_certificate_and_key(tmp_path: Path) -> None:
    """验证签发操作同时生成证书与私钥文件。Args: tmp_path。"""
    store = _store(tmp_path)
    instance_id = uuid4()
    material = await store.ensure(
        instance_id, application_uri=APPLICATION_URI, hostname="plant"
    )
    assert material.certificate_path.is_file()
    assert material.private_key_path.is_file()


async def test_ensure_is_idempotent(tmp_path: Path) -> None:
    """验证重复签发复用同一张证书。Args: tmp_path。"""
    store = _store(tmp_path)
    instance_id = uuid4()
    first = await store.ensure(
        instance_id, application_uri=APPLICATION_URI, hostname="plant"
    )
    second = await store.ensure(
        instance_id, application_uri=APPLICATION_URI, hostname="plant"
    )
    assert first.fingerprint_sha256 == second.fingerprint_sha256


async def test_two_instances_get_different_certificates(
    tmp_path: Path,
) -> None:
    """验证不同实例签发互不相同的证书。Args: tmp_path。"""
    store = _store(tmp_path)
    one = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    other = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    assert one.fingerprint_sha256 != other.fingerprint_sha256


async def test_private_key_is_only_readable_by_owner(tmp_path: Path) -> None:
    """验证生成的私钥文件权限仅限所有者读写。Args: tmp_path。"""
    store = _store(tmp_path)
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    mode = stat.S_IMODE(material.private_key_path.stat().st_mode)
    assert mode == KEY_FILE_MODE


async def test_material_never_carries_the_private_key(tmp_path: Path) -> None:
    """验证对外证书材料字符串表示不包含私钥内容。Args: tmp_path。"""
    store = _store(tmp_path)
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    secret = material.private_key_path.read_bytes()
    assert b"PRIVATE KEY" in secret
    assert "PRIVATE KEY" not in repr(material)


async def test_fingerprint_matches_the_der_on_disk(tmp_path: Path) -> None:
    """验证证书材料指纹与磁盘 DER 文件一致。Args: tmp_path。"""
    store = _store(tmp_path)
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    der = material.certificate_path.read_bytes()
    assert material.fingerprint_sha256 == fingerprint_of(der)


async def test_certificate_carries_the_application_uri_in_san(
    tmp_path: Path,
) -> None:
    """验证证书 SAN 扩展包含目标应用 URI。Args: tmp_path。"""
    store = _store(tmp_path)
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    certificate = x509.load_der_x509_certificate(
        material.certificate_path.read_bytes()
    )
    san = certificate.extensions.get_extension_for_class(
        x509.SubjectAlternativeName
    ).value
    uris = san.get_values_for_type(x509.UniformResourceIdentifier)
    assert uris == [APPLICATION_URI]


async def test_certificate_is_not_a_certificate_authority(
    tmp_path: Path,
) -> None:
    """验证生成的证书未标记为 CA 证书。Args: tmp_path。"""
    store = _store(tmp_path)
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    certificate = x509.load_der_x509_certificate(
        material.certificate_path.read_bytes()
    )
    constraints = certificate.extensions.get_extension_for_class(
        x509.BasicConstraints
    ).value
    assert constraints.ca is False


async def test_validity_end_follows_the_configured_window(
    tmp_path: Path,
) -> None:
    """验证证书有效期截止时间遵循配置天数。Args: tmp_path。"""
    store = PkiStore(
        tmp_path,
        valid_days=10,
        clock=FrozenClock(current=datetime(2026, 8, 12, tzinfo=UTC)),
    )
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    assert material.not_valid_after == datetime(2026, 8, 22, tzinfo=UTC)


async def test_private_key_is_pkcs8_pem_without_passphrase(
    tmp_path: Path,
) -> None:
    """验证私钥为无口令 2048 位 PEM 格式。Args: tmp_path。"""
    store = _store(tmp_path)
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="plant"
    )
    key = serialization.load_pem_private_key(
        material.private_key_path.read_bytes(), password=None
    )
    assert key.key_size == 2048


async def test_missing_key_file_makes_material_report_nothing(
    tmp_path: Path,
) -> None:
    """验证仅剩证书缺失私钥时返回无材料。Args: tmp_path。"""
    store = _store(tmp_path)
    instance_id = uuid4()
    material = await store.ensure(
        instance_id, application_uri=APPLICATION_URI, hostname="plant"
    )
    material.private_key_path.unlink()
    assert await store.material(instance_id) is None


async def test_the_key_is_created_owner_only_rather_than_narrowed_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证私钥创建时即具备仅所有者可读写权限。Args: tmp_path, monkeypatch。"""
    monkeypatch.setattr(Path, "chmod", lambda *_args, **_kwargs: None)
    previous = os.umask(0)
    try:
        material = await _store(tmp_path).ensure(
            uuid4(), application_uri=APPLICATION_URI, hostname="plant"
        )
    finally:
        os.umask(previous)
    mode = stat.S_IMODE(material.private_key_path.stat().st_mode)
    assert mode == KEY_FILE_MODE


async def test_a_stale_temporary_file_does_not_block_generation(
    tmp_path: Path,
) -> None:
    """验证残留临时文件不阻碍证书与私钥正常生成。Args: tmp_path。"""
    store = _store(tmp_path)
    instance_id = uuid4()
    stale = store.private_key_path(instance_id)
    stale.with_name(f"{stale.name}.tmp").write_bytes(b"half")
    material = await store.ensure(
        instance_id, application_uri=APPLICATION_URI, hostname="plant"
    )
    assert material.private_key_path.is_file()
    assert not stale.with_name(f"{stale.name}.tmp").exists()


@pytest.mark.parametrize("host", ["192.0.2.16", "2001:db8::16"])
async def test_new_certificates_include_the_public_ip_without_rotating_old_pins(
    tmp_path: Path, host: str
) -> None:
    """验证新证书 SAN 包含广播 IP 且后续变更不轮换既有证书。

    Args: tmp_path, host。
    """
    store = PkiStore(tmp_path, valid_days=30, advertised_host=host)
    instance_id = uuid4()
    first = await store.ensure(
        instance_id, application_uri=APPLICATION_URI, hostname="container"
    )
    certificate = x509.load_der_x509_certificate(
        first.certificate_path.read_bytes()
    )
    san = certificate.extensions.get_extension_for_class(
        x509.SubjectAlternativeName
    ).value
    assert ip_address(host) in san.get_values_for_type(x509.IPAddress)
    assert "container" in san.get_values_for_type(x509.DNSName)
    other = PkiStore(
        tmp_path, valid_days=30, advertised_host="new.example.test"
    )
    kept = await other.ensure(
        instance_id, application_uri=APPLICATION_URI, hostname="container"
    )
    assert first.fingerprint_sha256 == kept.fingerprint_sha256


async def test_non_ascii_hostname_is_idna_encoded_in_san(
    tmp_path: Path,
) -> None:
    """验证非 ASCII 主机名经 IDNA 编码写入 SAN。Args: tmp_path。"""
    store = PkiStore(
        tmp_path, valid_days=30, advertised_host="opc.example.test"
    )
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="运维主机.local"
    )
    certificate = x509.load_der_x509_certificate(
        material.certificate_path.read_bytes()
    )
    san = certificate.extensions.get_extension_for_class(
        x509.SubjectAlternativeName
    ).value
    dns_names = san.get_values_for_type(x509.DNSName)
    assert "运维主机.local".encode("idna").decode("ascii") in dns_names
    assert "opc.example.test" in dns_names


async def test_blank_hostname_still_issues_certificate_with_uri_san(
    tmp_path: Path,
) -> None:
    """验证空白主机名跳过 DNSName 并保留 URI SAN 正常签发。Args: tmp_path。"""
    store = _store(tmp_path)
    material = await store.ensure(
        uuid4(), application_uri=APPLICATION_URI, hostname="   "
    )
    certificate = x509.load_der_x509_certificate(
        material.certificate_path.read_bytes()
    )
    san = certificate.extensions.get_extension_for_class(
        x509.SubjectAlternativeName
    ).value
    assert san.get_values_for_type(x509.UniformResourceIdentifier) == [
        APPLICATION_URI
    ]
    assert san.get_values_for_type(x509.DNSName) == []

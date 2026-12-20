"""采集器应用证书手动签发、并发换证与已有身份保护。"""

import json
import os
import stat
from base64 import b64decode
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path
from threading import Barrier
from unittest.mock import patch
from uuid import UUID

import pytest
from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID

from collector_server.apps.collect.drivers.opcua.mapping import (
    UnsupportedSecurity,
)
from collector_server.apps.collect.drivers.opcua.pki import (
    CertificateChanged,
    ExternalCertificate,
    issue_client_certificate,
    read_client_certificate,
)
from collector_server.apps.collect.drivers.opcua.security import (
    load_identity,
    validate_pki_directory,
)
from collectwire.opcua import ClientCertificateIssue


def _request(expected: str | None = None) -> ClientCertificateIssue:
    """构造客户端证书签发或轮换测试请求。

    Args: expected。
    """
    return ClientCertificateIssue(
        actor_id=UUID(int=1),
        expected_sha256=expected,
        confirmed=expected is not None,
    )


def test_connection_never_issues_a_missing_certificate(tmp_path: Path) -> None:
    """验证加载缺失证书时不会自动签发新证书。

    Args: tmp_path。
    """
    with pytest.raises(UnsupportedSecurity, match="创建客户端证书"):
        load_identity(tmp_path)
    assert not list(tmp_path.iterdir())


def test_generated_certificate_is_a_self_signed_client_application(
    tmp_path: Path,
) -> None:
    """验证自动签发的证书符合自签名客户端应用证书约束。

    Args: tmp_path。
    """
    issue_client_certificate(tmp_path, _request())
    identity = load_identity(tmp_path)
    certificate = x509.load_der_x509_certificate(identity.certificate)
    certificate.verify_directly_issued_by(certificate)
    public_key = certificate.public_key()
    assert isinstance(public_key, rsa.RSAPublicKey)
    assert public_key.key_size >= 2048
    extensions = certificate.extensions
    assert not extensions.get_extension_for_class(
        x509.BasicConstraints
    ).value.ca
    usage = extensions.get_extension_for_class(x509.KeyUsage).value
    assert usage.digital_signature
    assert usage.content_commitment
    assert usage.key_encipherment
    assert usage.data_encipherment
    assert usage.key_cert_sign
    roles = extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    assert list(roles) == [ExtendedKeyUsageOID.CLIENT_AUTH]
    names = extensions.get_extension_for_class(x509.SubjectAlternativeName)
    assert names.value.get_values_for_type(x509.UniformResourceIdentifier) == [
        identity.application_uri
    ]
    assert identity.application_uri.startswith("urn:uuid:")
    generated = tmp_path / "generated"
    if os.name == "posix":
        assert stat.S_IMODE(generated.stat().st_mode) == 0o700
        key = generated / "client.key.pem"
        assert stat.S_IMODE(key.stat().st_mode) == 0o600
    assert "PRIVATE KEY" not in repr(identity)


@pytest.mark.parametrize("should_rotate", [False, True])
def test_concurrent_issuance_publishes_one_identity(
    tmp_path: Path, should_rotate: bool
) -> None:
    """验证并发签发或轮换时仅会发布一份有效客户端身份。

    Args: tmp_path, should_rotate。
    """
    barrier = Barrier(4, timeout=10)
    request = _request()
    if should_rotate:
        issue_client_certificate(tmp_path, request)
        request = _request(
            sha256(load_identity(tmp_path).certificate).hexdigest()
        )

    def issue() -> str | None:
        """在并发栅栏释放后尝试签发证书。"""
        barrier.wait()
        try:
            return issue_client_certificate(tmp_path, request).certificate_der
        except CertificateChanged:
            return None

    with ThreadPoolExecutor(max_workers=4) as pool:
        pending = [pool.submit(issue) for _ in range(4)]
        issued = [job.result(timeout=15) for job in pending]
    assert issued.count(None) == 3
    assert read_client_certificate(tmp_path).certificate_der in [
        v for v in issued if v
    ]
    assert not list(tmp_path.rglob(".client-*"))


def test_rotation_honours_old_fingerprint_and_keeps_application_uri(
    tmp_path: Path,
) -> None:
    """验证轮换证书校验旧指纹、保持应用 URI 并记录审计信息。

    Args: tmp_path。
    """
    issue_client_certificate(tmp_path, _request())
    first = load_identity(tmp_path)
    old = sha256(first.certificate).hexdigest()
    change = _request(old)
    second = issue_client_certificate(tmp_path, change)
    current = load_identity(tmp_path)
    assert current.application_uri == first.application_uri
    assert current.certificate != first.certificate
    assert current.private_key != first.private_key
    assert current.certificate == b64decode(second.certificate_der)
    assert read_client_certificate(tmp_path).can_replace
    for stale in (change, _request()):
        with pytest.raises(CertificateChanged):
            issue_client_certificate(tmp_path, stale)
    assert load_identity(tmp_path) == current
    audit = json.loads(
        (tmp_path / "generated" / "v-00000001" / "issuance.json").read_text()
    )
    assert audit["previous_sha256"] == old
    assert audit["sha256"] == sha256(current.certificate).hexdigest()
    assert audit["actor_id"] == str(change.actor_id)
    assert "PRIVATE KEY" not in str(audit)


def test_expired_managed_identity_can_be_replaced_after_restart(
    tmp_path: Path,
) -> None:
    """验证已过期的托管客户端身份在校验后允许被替换。

    Args: tmp_path。
    """
    with patch(
        "collector_server.apps.collect.drivers.opcua.pki.datetime"
    ) as clock:
        clock.now.return_value = datetime.now(UTC) - timedelta(days=400)
        expired = issue_client_certificate(tmp_path, _request())
    validate_pki_directory(tmp_path)
    with pytest.raises(UnsupportedSecurity, match="不在有效期内"):
        load_identity(tmp_path)
    assert expired.certificate_der
    assert read_client_certificate(tmp_path).can_replace
    fingerprint = sha256(b64decode(expired.certificate_der)).hexdigest()
    issue_client_certificate(tmp_path, _request(fingerprint))
    assert (
        sha256(load_identity(tmp_path).certificate).hexdigest() != fingerprint
    )


def test_failed_publication_preserves_the_old_identity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证发布失败时会保留原有身份且不残留临时文件。

    Args: tmp_path, monkeypatch。
    """
    issue_client_certificate(tmp_path, _request())
    current = load_identity(tmp_path)
    change = _request(sha256(current.certificate).hexdigest())

    def refuse(*_: object) -> None:
        """模拟发布阶段的写入失败异常。

        Args: _。
        """
        raise OSError("write failed")

    monkeypatch.setattr(Path, "rename", refuse)
    with pytest.raises(OSError, match="write failed"):
        issue_client_certificate(tmp_path, change)
    assert load_identity(tmp_path) == current
    assert not list(tmp_path.rglob(".client-*"))


@pytest.mark.parametrize("missing", ["client.der", "client.key.pem"])
@pytest.mark.parametrize("stored", ["manual", "generated"])
def test_incomplete_identity_is_never_replaced(
    tmp_path: Path, missing: str, stored: str
) -> None:
    """验证不完整的证书或私钥文件会被拒绝且不被覆盖替换。

    Args: tmp_path, missing, stored。
    """
    directory = tmp_path if stored == "manual" else tmp_path / "generated"
    directory.mkdir(exist_ok=True)
    present = "client.der" if missing == "client.key.pem" else "client.key.pem"
    (directory / present).write_bytes(b"preserve")
    for operation in (validate_pki_directory, load_identity):
        with pytest.raises(UnsupportedSecurity, match="无法读取采集器应用"):
            operation(tmp_path)
        assert not (directory / missing).exists()
        assert (directory / present).read_bytes() == b"preserve"
    if stored == "manual":
        assert not (tmp_path / "generated").exists()


def test_manual_identity_precedes_generated_and_invalid_files_block_connect(
    tmp_path: Path,
) -> None:
    """验证手动身份优先于托管身份且损坏文件会阻止加载。

    Args: tmp_path。
    """
    issue_client_certificate(tmp_path, _request())
    generated = load_identity(tmp_path)
    source = tmp_path / "other"
    source.mkdir()
    issue_client_certificate(source, _request())
    manual = load_identity(source)
    (tmp_path / "client.der").write_bytes(manual.certificate)
    (tmp_path / "client.key.pem").write_bytes(manual.private_key)
    assert load_identity(tmp_path) == manual
    assert not read_client_certificate(tmp_path).can_replace
    with pytest.raises(ExternalCertificate):
        issue_client_certificate(
            tmp_path, _request(sha256(manual.certificate).hexdigest())
        )
    (tmp_path / "client.der").write_bytes(b"corrupt")
    with pytest.raises(UnsupportedSecurity, match="DER"):
        load_identity(tmp_path)
    assert (tmp_path / "client.der").read_bytes() == b"corrupt"
    assert (tmp_path / "generated" / "client.der").read_bytes() == (
        generated.certificate
    )


def test_missing_mount_does_not_fall_back_to_another_identity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证指定目录缺失时不会回退使用其他位置的身份文件。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setenv("HOME", str(tmp_path))
    with pytest.raises(UnsupportedSecurity, match="COLLECT_OPCUA_PKI_DIR"):
        load_identity(tmp_path / "missing")
    assert not list(tmp_path.iterdir())


def test_read_only_directory_needs_an_existing_identity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证只读目录必须已存在有效身份且拒绝继续签发。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setattr(os, "access", lambda *_: False)
    with pytest.raises(UnsupportedSecurity, match="不可写"):
        validate_pki_directory(tmp_path)
    monkeypatch.undo()
    issue_client_certificate(tmp_path, _request())
    monkeypatch.setattr(os, "access", lambda *_: False)
    validate_pki_directory(tmp_path)
    with pytest.raises(ExternalCertificate):
        issue_client_certificate(tmp_path, _request("0" * 64))

"""守 OPC UA 客户端 PKI 空 generated 目录与残缺身份的边界行为。"""

import os
from hashlib import sha256
from pathlib import Path
from uuid import UUID

import pytest

from collector_server.apps.collect.drivers.opcua.mapping import (
    UnsupportedSecurity,
)
from collector_server.apps.collect.drivers.opcua.pki import (
    CertificateChanged,
    ExternalCertificate,
    existing_identity_directory,
    issue_client_certificate,
    read_client_certificate,
)
from collector_server.apps.collect.drivers.opcua.security import (
    load_identity,
    validate_pki_directory,
)
from collectwire.opcua import ClientCertificateIssue


def _request(expected: str | None = None) -> ClientCertificateIssue:
    """构造客户端证书签发或轮换请求。Args: expected。"""
    return ClientCertificateIssue(
        actor_id=UUID(int=1),
        expected_sha256=expected,
        confirmed=expected is not None,
    )


def test_empty_generated_directory_allows_startup_read_and_creation(
    tmp_path: Path,
) -> None:
    """验证空 generated 目录可读取、签发与轮换。Args: tmp_path。"""
    generated = tmp_path / "generated"
    generated.mkdir()
    assert existing_identity_directory(tmp_path) is None
    validate_pki_directory(tmp_path)
    reply = read_client_certificate(tmp_path)
    assert reply.certificate_der is None
    with pytest.raises(UnsupportedSecurity, match="创建客户端证书"):
        load_identity(tmp_path)

    issued = issue_client_certificate(tmp_path, _request())
    assert issued.certificate_der is not None
    assert issued.can_replace is True
    loaded = load_identity(tmp_path)
    assert read_client_certificate(tmp_path) == issued

    fingerprint = sha256(loaded.certificate).hexdigest()
    rotated = issue_client_certificate(tmp_path, _request(fingerprint))
    assert rotated.certificate_der != issued.certificate_der
    assert load_identity(tmp_path).application_uri == loaded.application_uri


def test_empty_generated_directory_rejects_stale_rotation_and_readonly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证空目录拒绝过期轮换与只读签发。

    Args: tmp_path, monkeypatch。
    """
    generated = tmp_path / "generated"
    generated.mkdir()
    with pytest.raises(CertificateChanged):
        issue_client_certificate(tmp_path, _request("0" * 64))
    monkeypatch.setattr(os, "access", lambda *_: False)
    with pytest.raises(ExternalCertificate):
        issue_client_certificate(tmp_path, _request())


def test_empty_version_subdir_is_ignored_until_identity_files_exist(
    tmp_path: Path,
) -> None:
    """验证空版本子目录在缺少身份文件时被忽略。Args: tmp_path。"""
    generated = tmp_path / "generated"
    (generated / "v-00000001").mkdir(parents=True)
    assert existing_identity_directory(tmp_path) is None
    assert read_client_certificate(tmp_path).certificate_der is None


def test_incomplete_generated_identity_keeps_protection_and_wraps_read_error(
    tmp_path: Path,
) -> None:
    """验证残缺身份目录保持保护并包装读取异常。Args: tmp_path。"""
    generated = tmp_path / "generated"
    generated.mkdir()
    (generated / "client.key.pem").write_bytes(b"preserve")
    assert existing_identity_directory(tmp_path) == generated
    with pytest.raises(UnsupportedSecurity, match="无法读取采集器应用证书"):
        read_client_certificate(tmp_path)
    with pytest.raises(CertificateChanged):
        issue_client_certificate(tmp_path, _request())

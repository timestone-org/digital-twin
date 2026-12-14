"""采集器应用证书的自签、并发首次生成与已有身份保护。"""

import os
import stat
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from cryptography import x509
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID

from collector_server.apps.collect.drivers.opcua.mapping import (
    UnsupportedSecurity,
)
from collector_server.apps.collect.drivers.opcua.security import (
    ClientIdentity,
    load_identity,
    validate_pki_directory,
)


def test_generated_certificate_is_a_self_signed_client_application(
    tmp_path: Path,
) -> None:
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


def test_concurrent_first_connections_choose_one_persistent_identity(
    tmp_path: Path,
) -> None:
    barrier = Barrier(4, timeout=10)

    def connect() -> ClientIdentity:
        barrier.wait()
        return load_identity(tmp_path)

    with ThreadPoolExecutor(max_workers=4) as pool:
        pending = [pool.submit(connect) for _ in range(4)]
        identities = [job.result(timeout=15) for job in pending]
    assert len({item.certificate for item in identities}) == 1
    assert len({item.private_key for item in identities}) == 1
    assert list(tmp_path.iterdir()) == [tmp_path / "generated"]
    assert load_identity(tmp_path) == identities[0]


@pytest.mark.parametrize("missing", ["client.der", "client.key.pem"])
@pytest.mark.parametrize("stored", ["manual", "generated"])
def test_incomplete_identity_is_never_replaced(
    tmp_path: Path, missing: str, stored: str
) -> None:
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
    generated = load_identity(tmp_path)
    source = tmp_path / "other"
    source.mkdir()
    manual = load_identity(source)
    (tmp_path / "client.der").write_bytes(manual.certificate)
    (tmp_path / "client.key.pem").write_bytes(manual.private_key)
    assert load_identity(tmp_path) == manual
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
    monkeypatch.setenv("HOME", str(tmp_path))
    with pytest.raises(UnsupportedSecurity, match="COLLECT_OPCUA_PKI_DIR"):
        load_identity(tmp_path / "missing")
    assert not list(tmp_path.iterdir())


def test_read_only_directory_needs_an_existing_identity(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(os, "access", lambda *_: False)
    with pytest.raises(UnsupportedSecurity, match="不可写"):
        validate_pki_directory(tmp_path)
    load_identity(tmp_path)
    validate_pki_directory(tmp_path)

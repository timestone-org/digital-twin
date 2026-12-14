"""证书发现只接受明确的 OPC UA 端点和有界公开证书。"""

import pytest
from pydantic import ValidationError

from collectwire.opcua import (
    MAX_CERTIFICATE_BASE64_CHARS,
    CertificateDiscoveryIn,
    CertificateDiscoveryOut,
    ClientCertificateReply,
)


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        (" opc.tcp://aveva:48031/ ", "opc.tcp://aveva:48031/"),
        ("opc.tcp://[fd00::1]:4840/test", "opc.tcp://[fd00::1]:4840/test"),
    ],
)
def test_certificate_discovery_retains_the_explicit_target(
    given: str, expected: str
) -> None:
    assert CertificateDiscoveryIn(endpoint=given).endpoint == expected


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://aveva:48031/",
        "opc.tcp://:48031/",
        "opc.tcp://aveva/",
        "opc.tcp://aveva:0/",
        "opc.tcp://operator:example@aveva:48031/",
        "opc.tcp://aveva:48031/#fragment",
        "opc.tcp://aveva:48031/?query",
        "opc.tcp://aveva:48031/invalid path",
        "opc.tcp://aveva:48031/in\x00valid",
        "opc.tcp://aveva:65536/",
    ],
)
def test_discovery_rejects_an_invalid_target(endpoint: str) -> None:
    with pytest.raises(ValidationError):
        CertificateDiscoveryIn(endpoint=endpoint)


def test_a_preview_keeps_the_wire_fields() -> None:
    preview = {
        "sha256": "a" * 64,
        "certificate_der": "dGVzdA==",
        "application_uri": "urn:test",
    }
    assert (
        CertificateDiscoveryOut.model_validate(preview).model_dump() == preview
    )


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("sha256", "wrong-fingerprint"),
        ("certificate_der", "a" * (MAX_CERTIFICATE_BASE64_CHARS + 1)),
        ("application_uri", ""),
    ],
)
def test_a_preview_rejects_invalid_fields(key: str, value: str) -> None:
    preview = {
        "sha256": "a" * 64,
        "certificate_der": "dGVzdA==",
        "application_uri": "urn:test",
    }
    preview[key] = value
    with pytest.raises(ValidationError):
        CertificateDiscoveryOut.model_validate(preview)


def test_client_certificate_must_explicitly_report_absence() -> None:
    empty = ClientCertificateReply(certificate_der=None)
    assert empty.model_dump() == {"certificate_der": None}
    for data in ({}, {"certificate_der": ""}, {"certificate_der": "!"}):
        with pytest.raises(ValidationError):
            ClientCertificateReply.model_validate(data)

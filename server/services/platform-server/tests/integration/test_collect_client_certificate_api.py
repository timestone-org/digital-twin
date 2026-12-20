"""采集器客户端证书查询的权限、空态和命令边界。"""

from base64 import b64encode
from datetime import UTC, datetime
from hashlib import sha256

import httpx
import pytest
from conftest import CollectFakes, SignHeaders
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from collectwire.commands import ACTION_READ_CLIENT_CERTIFICATE
from integration.collect_helpers import SOURCES

pytestmark = pytest.mark.requires_postgres
URL = f"{SOURCES}:read-client-certificate"  # 读取客户端证书接口路径


async def test_unissued_client_certificate_is_an_explicit_empty_result(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证未签发客户端证书时返回显式空结果并禁止缓存。

    Args: app_client, collect_fakes。
    """
    collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {"certificate_der": None},
    }
    response = await app_client.post(URL)
    assert response.status_code == 200
    assert response.json()["data"] is None
    assert response.headers["cache-control"] == "no-store"
    [sent] = collect_fakes.bus.sent
    assert sent.pop("should_include_certificate_access") is True
    assert set(sent) == {"request_id", "action", "deadline_ms", "traceparent"}


async def test_client_certificate_requires_management_permission(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    sign: SignHeaders,
) -> None:
    """验证查询客户端证书需要管理权限且拒绝未认证请求。

    Args: app_client, collect_fakes, sign。
    """
    response = await app_client.post(
        URL, headers=sign(["collect:view", "collect:operate"])
    )
    assert response.status_code == 403
    app_client.headers.clear()
    assert (await app_client.post(URL)).status_code == 401
    assert not collect_fakes.bus.sent


def _public_der(*uris: str) -> bytes:
    """生成带指定应用 URI 的自签名测试证书 DER 字节。

    Args: uris。
    """
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test Client")])
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(123)
        .not_valid_before(datetime(2026, 1, 1, tzinfo=UTC))
        .not_valid_after(datetime(2099, 1, 1, tzinfo=UTC))
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.UniformResourceIdentifier(uri) for uri in uris]
            ),
            critical=False,
        )
        .sign(key, hashes.SHA256())
    )
    return cert.public_bytes(serialization.Encoding.DER)


async def test_client_certificate_details_describe_the_downloaded_bytes(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    sign: SignHeaders,
) -> None:
    """验证查询客户端证书时返回与下载字节一致的元数据。

    Args: app_client, collect_fakes, sign。
    """
    raw = _public_der("urn:test:client")
    encoded = b64encode(raw).decode("ascii")
    collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {"certificate_der": encoded},
    }
    response = await app_client.post(URL, headers=sign(["collect:manage"]))
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["data"] == {
        "subject": "CN=Test Client",
        "issuer": "CN=Test Client",
        "application_uri": "urn:test:client",
        "sha256": sha256(raw).hexdigest(),
        "not_valid_before": "2026-01-01T00:00:00.000Z",
        "not_valid_after": "2099-01-01T00:00:00.000Z",
        "certificate_der": encoded,
        "can_replace": False,
    }


async def test_ambiguous_client_identity_cannot_be_downloaded(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证包含多个应用 URI 的证书返回 502 且不返回数据。

    Args: app_client, collect_fakes。
    """
    raw = _public_der("urn:client:one", "urn:client:two")
    collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {"certificate_der": b64encode(raw).decode("ascii")},
    }
    response = await app_client.post(URL)
    assert response.status_code == 502
    assert response.json()["data"] is None


@pytest.mark.parametrize(
    ("reply", "status"),
    [
        (None, 503),
        ({"status": "error", "reason": "unknown_action"}, 503),
        ({"status": "error", "reason": "driver_failed"}, 502),
        ({"status": "ok", "data": {}}, 502),
        ({"status": "ok", "data": {"certificate_der": "a"}}, 502),
        ({"status": "ok", "data": {"certificate_der": "dGVzdA=="}}, 502),
        (
            {
                "status": "ok",
                "data": {"certificate_der": None, "key": "private"},
            },
            502,
        ),
    ],
)
async def test_client_certificate_errors_are_not_reported_as_unissued(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    reply: dict[str, object] | None,
    status: int,
) -> None:
    """验证各类异常响应映射为错误状态码且不泄露敏感字段。

    Args: app_client, collect_fakes, reply, status。
    """
    if reply is not None:
        collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = reply
    response = await app_client.post(URL)
    assert response.status_code == status
    assert response.json()["data"] is None
    assert "private" not in response.text

"""只有明确的管理命令可以签发证书，缺少身份时禁止启用加密数据源。"""

from base64 import b64encode
from datetime import UTC, datetime
from hashlib import sha256

import httpx
import pytest
from conftest import CollectFakes, SignHeaders

from collectwire.commands import (
    ACTION_ISSUE_CLIENT_CERTIFICATE,
    ACTION_READ_CLIENT_CERTIFICATE,
)
from integration.collect_helpers import SOURCES, create_source, source_body
from integration.test_collect_client_certificate_api import _public_der
from platform_server.apps.collect.services import client_certificate

pytestmark = pytest.mark.requires_postgres
CREATE = f"{SOURCES}:create-client-certificate"  # 创建客户端证书路径
REPLACE = f"{SOURCES}:replace-client-certificate"  # 轮换客户端证书路径
HEADERS = {"Idempotency-Key": "certificate-issue-case"}  # 幂等请求头
CONFIRMED = {"expected_sha256": "a" * 64, "confirmed": True}  # 确认轮换载荷
SECURE = {  # 加密数据源选项
    "security_mode": "SignAndEncrypt",
    "security_policy": "Basic256Sha256",
    "server_certificate_sha256": "a" * 64,
}


@pytest.mark.parametrize(
    ("url", "body"), [(CREATE, None), (REPLACE, CONFIRMED)]
)
async def test_signing_requires_a_manager_and_a_key(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    sign: SignHeaders,
    url: str,
    body: dict[str, object] | None,
) -> None:
    """验证签发或轮换证书必须具备管理权限且提供幂等键。

    Args: app_client, collect_fakes, sign, url, body。
    """
    denied = await app_client.post(
        url,
        json=body,
        headers={**sign(["collect:view", "collect:operate"]), **HEADERS},
    )
    assert denied.status_code == 403
    assert (await app_client.post(url, json=body)).status_code == 400
    assert not collect_fakes.bus.sent


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"expected_sha256": "a" * 64},
        {**CONFIRMED, "confirmed": False},
        {**CONFIRMED, "confirmed": 1},
        {**CONFIRMED, "expected_sha256": "wrong"},
    ],
)
async def test_replacement_requires_explicit_confirmation_and_fingerprint(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    body: dict[str, object],
) -> None:
    """验证轮换证书必须携带显式确认标志与有效指纹。

    Args: app_client, collect_fakes, body。
    """
    response = await app_client.post(REPLACE, json=body, headers=HEADERS)
    assert response.status_code == 400
    assert not collect_fakes.bus.sent


@pytest.mark.parametrize(
    ("url", "body"), [(CREATE, None), (REPLACE, CONFIRMED)]
)
async def test_sign_only_once_and_return_public_identity(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    url: str,
    body: dict[str, object] | None,
) -> None:
    """验证同幂等键仅签发一次并返回公开证书指纹信息。

    Args: app_client, collect_fakes, url, body。
    """
    raw = _public_der("urn:test:collector")
    collect_fakes.bus.replies[ACTION_ISSUE_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {
            "certificate_der": b64encode(raw).decode(),
            "can_replace": True,
        },
    }
    for _ in range(2):
        response = await app_client.post(url, json=body, headers=HEADERS)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["data"]["sha256"] == sha256(raw).hexdigest()
        assert response.json()["data"]["can_replace"] is True
    [sent] = collect_fakes.bus.sent
    assert sent["client_certificate_issue"] == {
        "actor_id": app_client.headers["X-Auth-User-Id"],
        "expected_sha256": None if body is None else body["expected_sha256"],
        "confirmed": url == REPLACE,
    }
    assert "source_id" not in sent


@pytest.mark.parametrize(
    ("reason", "status"),
    [
        ("client_certificate_changed", 409),
        ("client_certificate_external", 409),
        ("unknown_action", 503),
        ("driver_failed", 502),
    ],
)
async def test_signing_failures_do_not_report_success(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    reason: str,
    status: int,
) -> None:
    """验证签发失败原因正确映射为对应错误状态码且数据为空。

    Args: app_client, collect_fakes, reason, status。
    """
    collect_fakes.bus.replies[ACTION_ISSUE_CLIENT_CERTIFICATE] = {
        "status": "error",
        "reason": reason,
    }
    response = await app_client.post(REPLACE, json=CONFIRMED, headers=HEADERS)
    assert response.status_code == status
    assert response.json()["data"] is None


async def test_unconfirmed_rotation_cannot_be_repeated(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证未确认结果的轮换请求不会以相同幂等键重发。

    Args: app_client, collect_fakes。
    """
    response = await app_client.post(REPLACE, json=CONFIRMED, headers=HEADERS)
    assert response.status_code == 503
    assert (
        await app_client.post(REPLACE, json=CONFIRMED, headers=HEADERS)
    ).status_code == 409
    assert len(collect_fakes.bus.sent) == 1


@pytest.mark.parametrize("is_missing", [True, False])
async def test_rotation_requires_a_different_certificate_in_reply(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes, is_missing: bool
) -> None:
    """验证轮换响应缺失或返回相同证书时提示重新读取。

    Args: app_client, collect_fakes, is_missing。
    """
    raw = _public_der("urn:test:collector")
    collect_fakes.bus.replies[ACTION_ISSUE_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {
            "certificate_der": None if is_missing else b64encode(raw).decode()
        },
    }
    response = await app_client.post(
        REPLACE,
        json={"expected_sha256": sha256(raw).hexdigest(), "confirmed": True},
        headers=HEADERS,
    )
    assert response.status_code == 503
    assert "重新读取" in response.json()["message"]


async def test_expired_certificate_blocks_encrypted_connections(
    app_client: httpx.AsyncClient,
    collect_fakes: CollectFakes,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证客户端证书过期时禁止创建加密数据源。

    Args: app_client, collect_fakes, monkeypatch。
    """
    monkeypatch.setattr(
        client_certificate, "utcnow", lambda: datetime(2100, 1, 1, tzinfo=UTC)
    )
    raw = _public_der("urn:test:collector")
    collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {"certificate_der": b64encode(raw).decode()},
    }
    response = await app_client.post(
        SOURCES, json=source_body(options_json=SECURE)
    )
    assert response.status_code == 409
    assert "更换证书" in response.json()["message"]
    assert not collect_fakes.bus.envelopes_of(ACTION_ISSUE_CLIENT_CERTIFICATE)


async def test_missing_certificate_blocks_encrypted_create_and_enable(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证缺少客户端证书时禁止创建或启用加密数据源。

    Args: app_client, collect_fakes。
    """
    collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {"certificate_der": None},
    }
    response = await app_client.post(
        SOURCES, json=source_body(options_json=SECURE)
    )
    assert response.status_code == 409
    assert "创建客户端证书" in response.json()["message"]
    source = await create_source(
        app_client, options_json=SECURE, is_enabled=False
    )
    url = f"{SOURCES}/{source['id']}"
    assert (
        await app_client.patch(url, json={"is_enabled": True})
    ).status_code == 409
    assert (await app_client.get(url)).json()["data"]["is_enabled"] is False
    assert not collect_fakes.bus.envelopes_of(ACTION_ISSUE_CLIENT_CERTIFICATE)


async def test_switch_to_encryption_checks_identity_and_allows_disable(
    app_client: httpx.AsyncClient, collect_fakes: CollectFakes
) -> None:
    """验证切换加密配置时校验客户端证书且允许直接停用。

    Args: app_client, collect_fakes。
    """
    source = await create_source(app_client)
    url = f"{SOURCES}/{source['id']}"
    assert not collect_fakes.bus.sent
    collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {"certificate_der": None},
    }
    assert (
        await app_client.patch(url, json={"options_json": SECURE})
    ).status_code == 409
    raw = _public_der("urn:test:collector")
    collect_fakes.bus.replies[ACTION_READ_CLIENT_CERTIFICATE] = {
        "status": "ok",
        "data": {"certificate_der": b64encode(raw).decode()},
    }
    assert (
        await app_client.patch(url, json={"options_json": SECURE})
    ).status_code == 200
    collect_fakes.bus.replies.clear()
    assert (
        await app_client.patch(url, json={"is_enabled": False})
    ).status_code == 200
    assert len(collect_fakes.bus.sent) == 2

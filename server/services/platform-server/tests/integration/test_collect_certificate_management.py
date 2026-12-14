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
CREATE = f"{SOURCES}:create-client-certificate"
REPLACE = f"{SOURCES}:replace-client-certificate"
HEADERS = {"Idempotency-Key": "certificate-issue-case"}
CONFIRMED = {"expected_sha256": "a" * 64, "confirmed": True}
SECURE = {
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

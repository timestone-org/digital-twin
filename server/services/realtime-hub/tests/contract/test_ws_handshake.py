"""验证 WebSocket 握手的子协议鉴权、匿名票据校验与连接配额契约。"""

import base64
import json
from typing import Protocol

import pytest
from fastapi import FastAPI
from realtime_hub.apps.channel.services import ticket_fingerprint
from realtime_hub.apps.channel.services.session import (
    CLOSE_ANONYMOUS_QUOTA,
    CLOSE_PUBLIC_GRANT_REVOKED,
)
from realtime_hub.apps.channel.services.user_codes import AccountUnusable
from realtime_hub.settings import API_PREFIX, INTERNAL_PREFIX, Settings
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from lib.auth import JwtCodec

pytestmark = pytest.mark.requires_postgres

WS_PATH = f"{API_PREFIX}/ws"  # WebSocket 端点路径
AUTH_SUBPROTOCOL = "dt.auth"  # 登录态鉴权子协议名
PUBLIC_SUBPROTOCOL = "dt.public"  # 公开链接鉴权子协议名
PUBLIC_TICKET = "public-ticket-for-tests"  # 测试用公开票据
PUBLIC_TOPIC = "opcua:9f8e7d6c"  # 测试用公开订阅主题
CLOSE_UNAUTHENTICATED = 1008  # 握手鉴权失败关闭码
EMBED_USER = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 嵌入会话测试用户标识


class UserCodeGrant(Protocol):
    """测试夹具暴露的用户权限登记协议。"""

    def grant(self, subject: str, codes: frozenset[str]) -> None:
        """登记指定用户持有的权限码。Args: subject, codes。"""
        ...


class FakeErrorSource(Protocol):
    """测试夹具暴露的回查失败注入协议。"""

    error: Exception | None


def _connect(client: TestClient, *protocols: str) -> None:
    """使用指定子协议建立 WebSocket 连接并读取首帧。Args: client, protocols。"""
    with client.websocket_connect(
        WS_PATH, subprotocols=list(protocols)
    ) as socket:
        socket.receive_json()


def test_a_valid_token_completes_the_handshake(
    application: FastAPI, token: object
) -> None:
    """验证合法访问令牌可完成握手并返回续期提示。Args: application, token。"""
    protocols = [AUTH_SUBPROTOCOL, token()]  # type: ignore[operator]  # 工厂
    with (
        TestClient(application) as client,
        client.websocket_connect(WS_PATH, subprotocols=protocols) as socket,
    ):
        hello = socket.receive_json()
    assert hello["type"] == "system"
    assert hello["event"] == "connected"
    assert "reauth_before" in hello


@pytest.mark.usefixtures("_clean")
def test_a_300_second_embed_access_uses_dt_auth_and_current_permissions(
    application: FastAPI,
    settings: Settings,
    codec: JwtCodec,
    user_codes: UserCodeGrant,
) -> None:
    """验证短时嵌入令牌通过登录子协议握手并按当前权限订阅。

    Args: application, settings, codec, user_codes。
    """
    user_codes.grant(EMBED_USER, frozenset({"opcua:view"}))
    embedded, _claims = codec.issue(
        subject=EMBED_USER,
        token_type="access",
        ttl_s=300,
        extra={"session_kind": "embed"},
    )
    protocols = [AUTH_SUBPROTOCOL, embedded]
    with TestClient(application) as client:
        _grant(client, settings.edge_service_key.get_secret_value())
        with client.websocket_connect(
            WS_PATH, subprotocols=protocols
        ) as socket:
            hello = socket.receive_json()
            accepted_subprotocol = socket.accepted_subprotocol
            socket.send_json(
                {
                    "action": "subscribe",
                    "topic": PUBLIC_TOPIC,
                    "req_id": "embed-1",
                }
            )
            acknowledged = socket.receive_json()
    assert (
        accepted_subprotocol,
        hello["event"],
        acknowledged["type"],
    ) == (AUTH_SUBPROTOCOL, "connected", "ack")


def test_no_subprotocol_at_all_is_refused(application: FastAPI) -> None:
    """验证未提供任何子协议的握手被拒绝。Args: application。"""
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client)
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_the_marker_alone_without_a_token_is_refused(
    application: FastAPI,
) -> None:
    """验证仅提供鉴权标记而缺少令牌的握手被拒绝。Args: application。"""
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client, AUTH_SUBPROTOCOL)
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_a_token_without_the_marker_is_refused(
    application: FastAPI, token: object
) -> None:
    """验证缺少鉴权标记子协议的令牌握手被拒绝。Args: application, token。"""
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client, token())  # type: ignore[operator]  # 同上
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_an_expired_token_is_refused(
    application: FastAPI, expired_token: str
) -> None:
    """验证过期令牌握手被拒绝。Args: application, expired_token。"""
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client, AUTH_SUBPROTOCOL, expired_token)
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_a_forged_signature_is_refused(application: FastAPI) -> None:
    """验证伪造签名的令牌握手被拒绝。Args: application。"""
    forged = JwtCodec(
        signing_key="forged-secret-0123456789abcdefgh",
        verification_keys=("forged-secret-0123456789abcdefgh",),
        issuer="auth-server",
    )
    raw, _claims = forged.issue(
        subject="3fa85f64-5717-4562-b3fc-2c963f66afa6",
        token_type="access",
        ttl_s=900,
    )
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client, AUTH_SUBPROTOCOL, raw)
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_the_alg_none_trick_is_refused(application: FastAPI) -> None:
    """验证声明无签名算法的令牌握手被拒绝。Args: application。"""
    header = _b64({"alg": "none", "typ": "JWT"})
    payload = _b64(
        {
            "sub": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
            "type": "access",
            "exp": 9999999999,
            "iat": 1,
            "jti": "x",
            "iss": "auth-server",
        }
    )
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client, AUTH_SUBPROTOCOL, f"{header}.{payload}.")
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_a_deactivated_account_is_refused_as_unauthenticated(
    application: FastAPI, token: object, user_codes: FakeErrorSource
) -> None:
    """验证停用账号的未过期令牌握手被拒绝。

    Args: application, token, user_codes。
    """
    user_codes.error = AccountUnusable("账号已停用")
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client, AUTH_SUBPROTOCOL, token())  # type: ignore[operator]  # 工厂
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def _b64(payload: dict[str, object]) -> str:
    """将字典载荷编码为无填充 Base64URL 字符串。Args: payload。"""
    raw = json.dumps(payload, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _grant(client: TestClient, service_key: str) -> None:
    """通过内部端点登记测试主题与公开票据授权。Args: client, service_key。"""
    headers = {"X-Service-Key": service_key}
    declared = client.post(
        f"{INTERNAL_PREFIX}/realtime/topics",
        json={
            "topic": PUBLIC_TOPIC,
            "required_code": "opcua:view",
            "publisher": "tests",
        },
        headers=headers,
    )
    granted = client.post(
        f"{INTERNAL_PREFIX}/realtime/public-grants",
        json={
            "ticket_hash": ticket_fingerprint(PUBLIC_TICKET),
            "topic": PUBLIC_TOPIC,
            "publisher": "tests",
        },
        headers=headers,
    )
    assert (declared.status_code, granted.status_code) == (200, 200)


@pytest.mark.usefixtures("_clean")
def test_a_granted_public_ticket_completes_the_handshake(
    application: FastAPI, settings: Settings
) -> None:
    """验证已授权公开票据可完成握手并订阅别名主题。

    Args: application, settings。
    """
    protocols = [PUBLIC_SUBPROTOCOL, PUBLIC_TICKET]
    with TestClient(application) as client:
        _grant(client, settings.edge_service_key.get_secret_value())
        with client.websocket_connect(
            WS_PATH, subprotocols=protocols
        ) as socket:
            hello = socket.receive_json()
            assert socket.accepted_subprotocol == PUBLIC_SUBPROTOCOL
            socket.send_json(
                {
                    "action": "subscribe",
                    "topic": f"public:{PUBLIC_TICKET}",
                    "req_id": "r1",
                }
            )
            ack = socket.receive_json()
    assert hello["event"] == "connected"
    assert ack["type"] == "ack"


@pytest.mark.usefixtures("_clean")
def test_an_unknown_public_ticket_is_refused_but_retryably(
    application: FastAPI,
) -> None:
    """验证未知公开票据以可重试关闭码被拒绝。Args: application。"""
    with (
        TestClient(application) as client,
        pytest.raises(WebSocketDisconnect) as refused,
    ):
        _connect(client, PUBLIC_SUBPROTOCOL, "never-granted-ticket")
    assert refused.value.code == CLOSE_PUBLIC_GRANT_REVOKED


@pytest.mark.usefixtures("_clean")
def test_a_public_ticket_cannot_subscribe_the_real_topic(
    application: FastAPI, settings: Settings
) -> None:
    """验证公开票据无法直接订阅真实主题名。Args: application, settings。"""
    protocols = [PUBLIC_SUBPROTOCOL, PUBLIC_TICKET]
    with TestClient(application) as client:
        _grant(client, settings.edge_service_key.get_secret_value())
        with client.websocket_connect(
            WS_PATH, subprotocols=protocols
        ) as socket:
            socket.receive_json()
            socket.send_json(
                {"action": "subscribe", "topic": PUBLIC_TOPIC, "req_id": "r1"}
            )
            denied = socket.receive_json()
    assert denied["type"] == "error"


@pytest.mark.usefixtures("_clean")
def test_a_ticket_past_its_quota_is_turned_away_retryably(
    crowded_application: FastAPI, settings: Settings
) -> None:
    """验证超出单票据连接配额的握手以可重试关闭码被拒绝。

    Args: crowded_application, settings。
    """
    protocols = [PUBLIC_SUBPROTOCOL, PUBLIC_TICKET]
    with TestClient(crowded_application) as client:
        _grant(client, settings.edge_service_key.get_secret_value())
        with (
            client.websocket_connect(WS_PATH, subprotocols=protocols),
            pytest.raises(WebSocketDisconnect) as refused,
        ):
            _connect(client, *protocols)
    assert refused.value.code == CLOSE_ANONYMOUS_QUOTA

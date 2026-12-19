"""语音 WS 握手拒绝时序单测：先升级再发精确关闭帧（1008/1013）。"""

import uuid
from dataclasses import dataclass, field
from typing import Any, cast

from pydantic import SecretStr

from knowledge_server.apps.speech.api import ws
from knowledge_server.apps.speech.services.protocol import (
    AUTH_SUBPROTOCOL,
    CLOSE_ASR_UNAVAILABLE,
    CLOSE_UNAUTHENTICATED,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.settings import Settings
from lib.auth import (
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
)
from lib.utils.timeutils import utcnow

SIGNING_SECRET = "s" * 32


@dataclass
class _RecordingSocket:
    headers: dict[str, str]
    events: list[tuple[str, Any]] = field(default_factory=list[tuple[str, Any]])

    async def accept(self, subprotocol: str | None = None) -> None:
        self.events.append(("accept", subprotocol))

    async def close(self, code: int = 1000) -> None:
        self.events.append(("close", code))


class _StubCatalog:
    async def refresh(self) -> None:
        return None


@dataclass
class _StubContainer:
    settings: Settings
    catalog: _StubCatalog = field(default_factory=_StubCatalog)

    def asr_config(self) -> None:
        return None


def _settings() -> Settings:
    return Settings(
        _env_file=None,  # type: ignore[call-arg]  # 理由：阻断读取宿主 .env
        postgres_host="placeholder",
        postgres_user="placeholder",
        postgres_password=SecretStr("placeholder"),
        postgres_db="placeholder",
        redis_host="placeholder",
        objectstore_endpoint="http://knowledge-test:9000",
        objectstore_bucket="placeholder",
        objectstore_access_key=SecretStr("placeholder"),
        objectstore_secret_key=SecretStr("s" * 16),
        edge_signing_secret=SecretStr(SIGNING_SECRET),
        edge_service_key=SecretStr("k" * 32),
        asr_enabled=False,
    )


def _signed_headers() -> dict[str, str]:
    user_id = str(uuid.uuid4())
    encoded_role = encode_identity("admin")
    permissions = encode_permissions((KNOWLEDGE_USE,))
    expires_at = int(utcnow().timestamp()) + 900
    context = SignedContext(
        user_id=user_id,
        role=encoded_role,
        permissions_b64=permissions,
        expires_at=expires_at,
    )
    return {
        "X-Auth-User-Id": user_id,
        "X-Auth-Username": encode_identity("tester"),
        "X-Auth-Role": encoded_role,
        "X-Auth-Permissions": permissions,
        "X-Auth-Exp": str(expires_at),
        "X-Auth-Sig": sign_context(SIGNING_SECRET, context),
    }


async def test_unauthenticated_speech_accepts_marker_before_1008() -> None:
    """带 dt.auth 但未鉴权时应先回显 dt.auth 升级，再发 1008 关闭帧。"""
    socket = _RecordingSocket(
        headers={"sec-websocket-protocol": f"{AUTH_SUBPROTOCOL}, bad-token"}
    )
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [
        ("accept", AUTH_SUBPROTOCOL),
        ("close", CLOSE_UNAUTHENTICATED),
    ]


async def test_missing_subprotocol_speech_accepts_before_1008() -> None:
    """未携带子协议头时也应先 accept(None) 再发 1008，避免被转为 HTTP 403。"""
    socket = _RecordingSocket(headers={})
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [
        ("accept", None),
        ("close", CLOSE_UNAUTHENTICATED),
    ]


async def test_unknown_subprotocol_is_never_echoed_on_reject() -> None:
    """客户端仅携带未知子协议时不得回显它，直接拒绝连接。"""
    socket = _RecordingSocket(
        headers={"sec-websocket-protocol": "unknown.proto"}
    )
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [("close", CLOSE_UNAUTHENTICATED)]


async def test_unavailable_asr_accepts_marker_before_1013() -> None:
    """鉴权通过但 ASR 不可用时应先 accept(dt.auth) 再发 1013 关闭帧。"""
    headers = _signed_headers()
    headers["sec-websocket-protocol"] = f"{AUTH_SUBPROTOCOL}, good-token"
    socket = _RecordingSocket(headers=headers)
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [
        ("accept", AUTH_SUBPROTOCOL),
        ("close", CLOSE_ASR_UNAVAILABLE),
    ]

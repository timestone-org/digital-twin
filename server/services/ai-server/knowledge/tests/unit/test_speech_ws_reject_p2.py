"""验证语音 WebSocket 握手拒绝时先建立升级再发送对应关闭码的契约。"""

import uuid
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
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

SIGNING_SECRET = "s" * 32  # 测试用边缘签名密钥


@dataclass
class _RecordingSocket:
    """记录 WebSocket accept 与 close 调用时序的模拟连接。"""

    headers: dict[str, str]
    events: list[tuple[str, Any]] = field(default_factory=list[tuple[str, Any]])

    async def accept(self, subprotocol: str | None = None) -> None:
        """记录握手接受及所选子协议。Args: subprotocol。"""
        self.events.append(("accept", subprotocol))

    async def close(self, code: int = 1000) -> None:
        """记录连接关闭状态码。Args: code。"""
        self.events.append(("close", code))


class _StubCatalog:
    """提供空操作的模型目录桩对象。"""

    async def refresh(self) -> None:
        """执行空操作以模拟目录刷新。"""
        return None  # noqa: RET501


@dataclass
class _StubContainer:
    """提供语音路由测试所需的最小依赖容器桩。"""

    settings: Settings
    catalog: _StubCatalog = field(default_factory=_StubCatalog)

    def asr_config(self) -> None:
        """返回空以模拟语音识别服务不可用。"""
        return None  # noqa: RET501


def _settings() -> Settings:
    """构造关闭语音识别功能的测试配置对象。"""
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
    """构造携带有效签名与知识库权限的鉴权请求头。"""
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
    """验证携带认证标记但未鉴权时先回显子协议再以 1008 关闭。"""
    socket = _RecordingSocket(
        headers={"sec-websocket-protocol": f"{AUTH_SUBPROTOCOL}, bad-token"}
    )
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [
        ("accept", AUTH_SUBPROTOCOL),
        ("close", CLOSE_UNAUTHENTICATED),
    ]


async def test_missing_subprotocol_speech_accepts_before_1008() -> None:
    """验证未携带子协议头时先无子协议接受连接再以 1008 关闭。"""
    socket = _RecordingSocket(headers={})
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [
        ("accept", None),
        ("close", CLOSE_UNAUTHENTICATED),
    ]


async def test_unknown_subprotocol_is_never_echoed_on_reject() -> None:
    """验证仅携带未知子协议时直接以 1008 拒绝且不回显子协议。"""
    socket = _RecordingSocket(
        headers={"sec-websocket-protocol": "unknown.proto"}
    )
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [("close", CLOSE_UNAUTHENTICATED)]


async def test_unavailable_asr_accepts_marker_before_1013() -> None:
    """验证鉴权通过但语音服务不可用时先回显子协议再以 1013 关闭。"""
    headers = _signed_headers()
    headers["sec-websocket-protocol"] = f"{AUTH_SUBPROTOCOL}, good-token"
    socket = _RecordingSocket(headers=headers)
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert socket.events == [
        ("accept", AUTH_SUBPROTOCOL),
        ("close", CLOSE_ASR_UNAVAILABLE),
    ]


async def test_speech_checks_auth_subprotocol_marker_once_per_handshake(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单次语音握手拒绝路径仅解析一次认证子协议标记。

    Args: monkeypatch。
    """
    calls = 0
    original = ws._offers_marker

    def _counting_offers_marker(websocket: Any) -> bool:
        """记录标记解析次数并调用目标判定函数。Args: websocket。"""
        nonlocal calls
        calls += 1
        return original(websocket)

    monkeypatch.setattr(ws, "_offers_marker", _counting_offers_marker)
    socket = _RecordingSocket(
        headers={"sec-websocket-protocol": f"{AUTH_SUBPROTOCOL}, bad-token"}
    )
    await ws.speech(cast(Any, socket), cast(Any, _StubContainer(_settings())))
    assert calls == 1
    assert socket.events == [
        ("accept", AUTH_SUBPROTOCOL),
        ("close", CLOSE_UNAUTHENTICATED),
    ]

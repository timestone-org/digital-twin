"""验证语音输入 WebSocket 端点的鉴权握手、开关关闭与识别收发契约。"""

from dataclasses import replace

import httpx
import pytest
from conftest import HeaderFactory
from fastapi import FastAPI
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from unit.funasr_fakes import FakeFunAsr, Script

from knowledge_server.app import build_app
from knowledge_server.apps.speech.services.protocol import (
    AUTH_SUBPROTOCOL,
    CLOSE_ASR_UNAVAILABLE,
    CLOSE_UNAUTHENTICATED,
    SPEECH_WS_PATH,
)
from knowledge_server.catalog import KNOWLEDGE_WRITE
from knowledge_server.container import Container
from knowledge_server.settings import API_PREFIX, Settings
from llmcore.catalog_client import CatalogCache, CatalogClient

PROTOCOLS = [AUTH_SUBPROTOCOL, "access-token-for-tests"]  # 测试握手子协议
PCM = bytes(range(256)) * 8  # 测试音频帧载荷
ASR_KEY = "test-asr-gateway-key"  # 测试语音服务密钥


def _connect(
    client: TestClient,
    headers: dict[str, str],
    protocols: list[str] = PROTOCOLS,
) -> None:
    """建立语音识别 WebSocket 连接并读取首帧响应。

    Args: client, headers, protocols。
    """
    with client.websocket_connect(
        SPEECH_WS_PATH, subprotocols=protocols, headers=headers
    ) as socket:
        socket.receive_json()


def test_no_signed_headers_is_refused_before_accept(
    settings: Settings,
) -> None:
    """验证缺少签名请求头的连接在握手前被拒绝。

    Args: settings。
    """
    client = TestClient(build_app(settings))
    with pytest.raises(WebSocketDisconnect) as refused:
        _connect(client, {})
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_signed_headers_without_knowledge_use_are_refused(
    settings: Settings, sign: object
) -> None:
    """验证缺少知识库使用权限的连接被拒绝。

    Args: settings, sign。
    """
    headers = sign((KNOWLEDGE_WRITE,))  # type: ignore[operator]  # 工厂
    client = TestClient(build_app(settings))
    with pytest.raises(WebSocketDisconnect) as refused:
        _connect(client, headers)
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_a_handshake_without_the_marker_is_refused(
    settings: Settings, sign: object
) -> None:
    """验证未声明鉴权子协议的握手连接被拒绝。

    Args: settings, sign。
    """
    headers = sign()  # type: ignore[operator]  # 工厂
    client = TestClient(build_app(settings))
    with pytest.raises(WebSocketDisconnect) as refused:
        _connect(client, headers, protocols=[])
    assert refused.value.code == CLOSE_UNAUTHENTICATED


def test_speech_switched_off_closes_retryably(
    settings: Settings, sign: HeaderFactory
) -> None:
    """验证语音识别关闭时以可重试状态码断开连接。

    Args: settings, sign。
    """
    headers = sign()
    disabled = settings.model_copy(update={"asr_enabled": False})
    client = TestClient(_with_catalog(disabled, None))
    with pytest.raises(WebSocketDisconnect) as refused:
        _connect(client, headers)
    assert refused.value.code == CLOSE_ASR_UNAVAILABLE


def _with_catalog(
    settings: Settings, url: str | None, *, is_enabled: bool = True
) -> FastAPI:
    """构造挂载指定模型目录响应的应用实例。

    Args: settings, url, is_enabled。
    """

    def catalog(_request: httpx.Request) -> httpx.Response:
        """返回预设的语音识别目录响应。

        Args: _request。
        """
        if url is None:
            return httpx.Response(200, json={"data": {}})
        return httpx.Response(
            200,
            json={
                "data": {
                    "providers": [
                        {
                            "id": "asr-provider",
                            "name": "FunASR",
                            "kind": "funasr",
                            "base_url": url,
                            "api_key": ASR_KEY,
                            "is_enabled": is_enabled,
                            "models": [{"name": "2pass", "kind": "asr"}],
                        }
                    ],
                    "assignments": [
                        {
                            "purpose": "knowledge.asr",
                            "provider_id": "asr-provider",
                            "model_name": "2pass",
                        }
                    ],
                }
            },
        )

    source = CatalogClient(
        base_url="http://platform", service_key="test", timeout_s=1
    )
    source.use_transport(httpx.MockTransport(catalog))
    app = build_app(settings)
    container: Container = app.state.container
    app.state.container = replace(
        container, catalog=CatalogCache(source, ttl_s=10)
    )
    return app


def test_disabled_assignment_suppresses_legacy_asr(
    settings: Settings, sign: HeaderFactory
) -> None:
    """验证禁用目录分配会屏蔽旧版环境变量语音配置。

    Args: settings, sign。
    """
    wired = settings.model_copy(
        update={"asr_enabled": True, "asr_url": "ws://legacy"}
    )
    client = TestClient(
        _with_catalog(wired, "ws://configured", is_enabled=False)
    )
    headers = sign()
    capability = client.get(f"{API_PREFIX}/capabilities", headers=headers)
    assert capability.json()["data"]["is_asr_enabled"] is False
    with pytest.raises(WebSocketDisconnect) as refused:
        _connect(client, headers)
    assert refused.value.code == CLOSE_ASR_UNAVAILABLE


@pytest.mark.parametrize(
    "source", ["environment", "catalog", "catalog-overrides-env"]
)
def test_the_full_round_trip_against_a_fake_funasr(
    settings: Settings, sign: HeaderFactory, source: str
) -> None:
    """验证语音识别从握手、音频流到终稿收口的完整往返契约。

    Args: settings, sign, source。
    """
    fake = FakeFunAsr(Script(online=("冷", "却水"), offline="冷却水出口温度？"))
    headers = sign()
    with fake.threaded() as url:
        endpoint = f"{url}/recognize/"
        wired = settings.model_copy(
            update={
                "asr_enabled": source != "catalog",
                "asr_url": (
                    endpoint if source == "environment" else "ws://legacy"
                ),
            }
        )
        client = TestClient(
            _with_catalog(wired, None if source == "environment" else endpoint)
        )
        capability = client.get(f"{API_PREFIX}/capabilities", headers=headers)
        assert capability.json()["data"]["is_asr_enabled"] is True
        with client.websocket_connect(
            SPEECH_WS_PATH, subprotocols=PROTOCOLS, headers=headers
        ) as socket:
            assert socket.accepted_subprotocol == AUTH_SUBPROTOCOL
            socket.send_bytes(PCM)
            assert socket.receive_json() == {"type": "system", "event": "ready"}
            first = socket.receive_json()
            socket.send_bytes(PCM)
            second = socket.receive_json()
            socket.send_json({"action": "stop"})
            final = socket.receive_json()
            done = socket.receive_json()
    assert first == {
        "type": "data",
        "payload": {"stage": "partial", "text": "冷"},
    }
    assert second["payload"] == {"stage": "partial", "text": "冷却水"}
    assert final == {
        "type": "data",
        "payload": {"stage": "final", "text": "冷却水出口温度？"},
    }
    assert done == {"type": "system", "event": "done"}
    assert fake.audio()[0] == PCM
    assert fake.init()["mode"] == "2pass"
    assert fake.path == "/recognize/"
    assert fake.authorization == (
        None if source == "environment" else f"Bearer {ASR_KEY}"
    )

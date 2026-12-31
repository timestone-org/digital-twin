"""提供语音输入 WebSocket 连接入口、鉴权校验与会话中继。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, WebSocket

from knowledge_server.apps.speech.api.adapter import StarletteSocket
from knowledge_server.apps.speech.services.bridge import (
    AsrLeg,
    OpenLeg,
    RelayLimits,
    relay,
)
from knowledge_server.apps.speech.services.funasr import FunAsrConfig, open_leg
from knowledge_server.apps.speech.services.protocol import (
    AUTH_SUBPROTOCOL,
    CLOSE_ASR_UNAVAILABLE,
    CLOSE_UNAUTHENTICATED,
    SPEECH_WS_PATH,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.container import Container
from knowledge_server.deps import get_container
from knowledge_server.settings import Settings
from lib.auth import CallerContext, decode_caller
from lib.logging import get_logger
from lib.utils.timeutils import utcnow

_logger = get_logger("knowledge.speech.ws")

router = APIRouter(tags=["speech"])

REQUIRED = frozenset({KNOWLEDGE_USE})  # 语音输入所需权限码


@router.websocket(SPEECH_WS_PATH)
async def speech(
    websocket: WebSocket,
    container: Annotated[Container, Depends(get_container)],
) -> None:
    """处理单条语音输入连接。Args: websocket, container。"""
    settings = container.settings
    has_marker = _offers_marker(websocket)
    caller = _authenticate(websocket, settings, has_marker=has_marker)
    if caller is None:
        await _reject(
            websocket,
            code=CLOSE_UNAUTHENTICATED,
            subprotocol=AUTH_SUBPROTOCOL if has_marker else None,
        )
        return
    await container.catalog.refresh()
    config = container.asr_config()
    if config is None:
        await _reject(
            websocket,
            code=CLOSE_ASR_UNAVAILABLE,
            subprotocol=AUTH_SUBPROTOCOL,
        )
        return
    await websocket.accept(subprotocol=AUTH_SUBPROTOCOL)
    await _serve(websocket, caller, config, _limits(settings))


async def _reject(
    websocket: WebSocket, *, code: int, subprotocol: str | None = None
) -> None:
    """按指定关闭码拒绝并关闭握手连接。

    Args: websocket, code, subprotocol。
    """
    raw_protocols = websocket.headers.get("sec-websocket-protocol")
    if subprotocol is not None or not raw_protocols:
        await websocket.accept(subprotocol=subprotocol)
    await websocket.close(code=code)


def _authenticate(
    websocket: WebSocket, settings: Settings, *, has_marker: bool
) -> CallerContext | None:
    """校验连接身份与语音输入权限。

    Args: websocket, settings, has_marker。
    """
    if not has_marker:
        _logger.info("speech_handshake_rejected", "没报 dt.auth 子协议")
        return None
    outcome = decode_caller(
        websocket.headers,
        signing_secret=settings.edge_signing_secret.get_secret_value(),
        now=utcnow(),
    )
    if outcome.caller is None:
        _logger.info(
            "speech_handshake_rejected", "身份头不可信", reason=outcome.reason
        )
        return None
    if not outcome.caller.has_all(REQUIRED):
        _logger.info(
            "speech_handshake_rejected",
            "没有 knowledge:use",
            user_id=str(outcome.caller.user_id),
        )
        return None
    return outcome.caller


def _offers_marker(websocket: WebSocket) -> bool:
    """判断客户端是否申报认证子协议标记。

    Args: websocket。
    """
    raw = websocket.headers.get("sec-websocket-protocol", "")
    offered = [item.strip() for item in raw.split(",") if item.strip()]
    return bool(offered) and offered[0] == AUTH_SUBPROTOCOL


async def _serve(
    websocket: WebSocket,
    caller: CallerContext,
    config: FunAsrConfig,
    limits: RelayLimits,
) -> None:
    """建立语音输入会话并执行中继转发。

    Args: websocket, caller, config, limits。
    """
    user_id = str(caller.user_id)
    _logger.info("speech_session_opened", user_id=user_id)
    await relay(StarletteSocket(websocket), _leg_opener(config), limits)
    _logger.info("speech_session_closed", user_id=user_id)


def _leg_opener(config: FunAsrConfig) -> OpenLeg:
    """创建单次语音会话的识别连接开启函数。

    Args: config。
    """
    wav_name = f"dt-{uuid.uuid4().hex[:8]}"

    async def opener() -> AsrLeg:
        """建立单条语音识别上游连接。"""
        return await open_leg(config, wav_name=wav_name)

    return opener


def _limits(settings: Settings) -> RelayLimits:
    """从服务配置构建中继时限参数。

    Args: settings。
    """
    return RelayLimits(
        final_timeout_s=settings.asr_final_timeout_s,
        idle_timeout_s=settings.asr_idle_timeout_s,
        max_utterance_s=settings.asr_max_utterance_s,
    )

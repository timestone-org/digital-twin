"""语音输入的 WebSocket 端点：握手认人、开关判定、把连接交给中继。

⚠ 鉴权路径与 HTTP 不同：token 走子协议，边缘用 `/_auth_ws` 把它映射成
`Authorization` 去问 auth-server，再注入 X-Auth-* 签名头——本端点读的仍是那组
签名头，一行 JWT 代码都没有（同 `deps.py` 的口径）。拒绝握手时通过 `_reject`
先完成 101 升级再发精确关闭帧（1008/1013），避免 Uvicorn 将握手前 close 转为
HTTP 403 导致浏览器仅收到 1006。
"""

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

# 与检索同一个码：能问就能用嘴问
REQUIRED = frozenset({KNOWLEDGE_USE})


@router.websocket(SPEECH_WS_PATH)
async def speech(
    websocket: WebSocket,
    container: Annotated[Container, Depends(get_container)],
) -> None:
    """一条语音输入连接的完整生命周期。

    Args: websocket, container。
    """
    settings = container.settings
    caller = _authenticate(websocket, settings)
    if caller is None:
        await _reject(
            websocket,
            code=CLOSE_UNAUTHENTICATED,
            subprotocol=(
                AUTH_SUBPROTOCOL if _offers_marker(websocket) else None
            ),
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
    """升级后再发关闭帧，确保 Uvicorn 与浏览器收到精确关闭码。

    ⚠ RFC 6455 禁止握手前携带 WS 关闭帧；未 accept 时 close 会被 Uvicorn
    吞成 HTTP 403，浏览器仅见 1006，导致前端 1008/1013 提示不可达。
    仅回显白名单子协议 `dt.auth`，绝不回显凭据或未知子协议。

    Args: websocket, code, subprotocol。
    """
    raw_protocols = websocket.headers.get("sec-websocket-protocol")
    if subprotocol is not None or not raw_protocols:
        await websocket.accept(subprotocol=subprotocol)
    await websocket.close(code=code)


def _authenticate(
    websocket: WebSocket, settings: Settings
) -> CallerContext | None:
    """验签名头、验权限码；不通过给 None 并记下卡在哪一步。

    Args: websocket, settings。
    """
    if not _offers_marker(websocket):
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
    """客户端报的第一个子协议是不是 `dt.auth`。

    ⚠ 服务端只能回一个客户端报过的值，否则浏览器判握手失败；边缘也只把
    这个形状里的 token 映射成 Authorization。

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
    user_id = str(caller.user_id)
    _logger.info("speech_session_opened", user_id=user_id)
    await relay(StarletteSocket(websocket), _leg_opener(config), limits)
    _logger.info("speech_session_closed", user_id=user_id)


def _leg_opener(config: FunAsrConfig) -> OpenLeg:
    """按配置造出「连一次 FunASR」的动作；wav_name 一条连接一个。

    Args: config。
    """
    wav_name = f"dt-{uuid.uuid4().hex[:8]}"

    async def opener() -> AsrLeg:
        return await open_leg(config, wav_name=wav_name)

    return opener


def _limits(settings: Settings) -> RelayLimits:
    return RelayLimits(
        final_timeout_s=settings.asr_final_timeout_s,
        idle_timeout_s=settings.asr_idle_timeout_s,
        max_utterance_s=settings.asr_max_utterance_s,
    )

"""客户端 WebSocket 实时通道端点，基于子协议标记与凭据完成握手鉴权与通信。"""

import asyncio
import json
import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Annotated, cast

from anyio import CancelScope
from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect

from lib.logging import get_logger
from lib.utils.timeutils import Clock, utcnow
from realtime_hub.apps.channel.deps import get_container
from realtime_hub.apps.channel.errors import UserCodesUnavailable
from realtime_hub.apps.channel.services import (
    AnonymousQuotaExceeded,
    AuthenticationRejected,
    ConnectionRegistry,
    Handshake,
    PublicGrantRejected,
)
from realtime_hub.apps.channel.services.session import (
    CLOSE_ANONYMOUS_QUOTA,
    CLOSE_PUBLIC_GRANT_REVOKED,
    CLOSE_TOKEN_EXPIRED,
    TYPE_ERROR,
    TYPE_SYSTEM,
    is_expired,
    needs_reauth,
)
from realtime_hub.container import Container
from realtime_hub.settings import API_PREFIX

_logger = get_logger("realtime.ws")

router = APIRouter(prefix=API_PREFIX, tags=["realtime"])

AUTH_SUBPROTOCOL = "dt.auth"  # 登录态子协议标记
PUBLIC_SUBPROTOCOL = "dt.public"  # 匿名票据子协议标记
SUBPROTOCOL_MARKERS = (AUTH_SUBPROTOCOL, PUBLIC_SUBPROTOCOL)  # 合法标记集合
CLOSE_UNAUTHENTICATED = 1008  # 鉴权失败关闭码
CLOSE_DEPENDENCY_DOWN = 1013  # 依赖不可用关闭码
SUBPROTOCOL_COUNT = 2  # 握手所需子协议数量

type DeadlineWaiter = Callable[[asyncio.Event, float], Awaitable[None]]


@router.websocket("/ws")
async def channel(
    websocket: WebSocket,
    container: Annotated[Container, Depends(get_container)],
) -> None:
    """处理单条客户端 WebSocket 连接生命周期。Args: websocket, container。"""
    accepted = await _handshake(websocket, container)
    if accepted is None:
        return
    await _serve(websocket, container, accepted)


async def _serve(
    websocket: WebSocket, container: Container, handshake: Handshake
) -> None:
    """登记连接并运行收发与生命周期清理流程。

    Args: websocket, container, handshake。
    """

    close_lock = asyncio.Lock()
    is_closed = False

    async def _send_or_disconnect(call: Callable[[], Awaitable[None]]) -> None:
        """执行发送回调并在连接已关闭时转为断开异常。Args: call。"""
        if is_closed:
            raise WebSocketDisconnect(code=1000)
        try:
            await call()
        except RuntimeError:
            if is_closed:
                raise WebSocketDisconnect(code=1000) from None
            raise

    async def send(message: dict[str, object]) -> None:
        """发送结构化消息字典。Args: message。"""
        await _send_or_disconnect(lambda: websocket.send_json(message))

    async def send_frame(frame: str) -> None:
        """发送已编码的文本帧。Args: frame。"""
        await _send_or_disconnect(lambda: websocket.send_text(frame))

    async def close_once(code: int) -> None:
        """幂等关闭连接。Args: code。"""
        nonlocal is_closed
        async with close_lock:
            if is_closed:
                return
            is_closed = True
            await websocket.close(code=code)

    session = container.session
    try:
        connection = await session.open(
            handshake, send=send, send_frame=send_frame
        )
    except AnonymousQuotaExceeded:  # pragma: no cover  # 并发抢名额窄窗口
        await close_once(CLOSE_ANONYMOUS_QUOTA)
        return
    except WebSocketDisconnect:
        return
    connection.close = close_once
    try:
        await _pump(websocket, container, connection_id=connection.id)
    except WebSocketDisconnect:
        pass
    finally:
        with CancelScope(shield=True):
            await session.close(connection.id)


async def _reject(
    websocket: WebSocket, *, code: int, subprotocol: str | None = None
) -> None:
    """接受握手并以指定关闭码断开连接。

    Args: websocket, code, subprotocol。
    """
    raw_protocols = websocket.headers.get("sec-websocket-protocol")
    if subprotocol is not None or not raw_protocols:
        await websocket.accept(subprotocol=subprotocol)
    await websocket.close(code=code)


async def _handshake(
    websocket: WebSocket, container: Container
) -> Handshake | None:
    """校验子协议凭据并完成连接握手。

    Args: websocket, container。
    """
    offered = _credential_from_subprotocols(websocket)
    if offered is None:
        await _reject(
            websocket,
            code=CLOSE_UNAUTHENTICATED,
            subprotocol=_offered_marker(websocket),
        )
        return None
    marker, credential = offered
    handshake = await _authenticate(websocket, container, marker, credential)
    if handshake is None:
        return None
    if not await container.session.has_room(handshake):
        await _reject(websocket, code=CLOSE_ANONYMOUS_QUOTA, subprotocol=marker)
        return None
    await websocket.accept(subprotocol=marker)
    return handshake


async def _authenticate(
    websocket: WebSocket, container: Container, marker: str, credential: str
) -> Handshake | None:
    """按子协议标记校验凭据，失败时关闭连接。

    Args: websocket, container, marker, credential。
    """
    session = container.session
    try:
        if marker == PUBLIC_SUBPROTOCOL:
            return await session.authenticate_public(credential)
        return await session.authenticate(credential)
    except AuthenticationRejected:
        await _reject(websocket, code=CLOSE_UNAUTHENTICATED, subprotocol=marker)
    except PublicGrantRejected:
        await _reject(
            websocket, code=CLOSE_PUBLIC_GRANT_REVOKED, subprotocol=marker
        )
    except UserCodesUnavailable:
        await _reject(websocket, code=CLOSE_DEPENDENCY_DOWN, subprotocol=marker)
    return None


async def _pump(
    websocket: WebSocket,
    container: Container,
    *,
    connection_id: uuid.UUID,
    clock: Clock = utcnow,
    deadline_waiter: DeadlineWaiter | None = None,
) -> None:
    """并行驱动入站帧接收与凭据期限监控。

    Args: websocket, container, connection_id, clock, deadline_waiter。
    """
    waiter = deadline_waiter or _wait_for_deadline
    connections = container.connections
    tasks = (
        asyncio.create_task(
            _receive_frames(websocket, container, connection_id=connection_id)
        ),
        asyncio.create_task(
            _drive_credential_deadline(
                websocket,
                connections,
                connection_id,
                clock=clock,
                deadline_waiter=waiter,
            )
        ),
    )
    try:
        done, _pending = await asyncio.wait(
            tasks, return_when=asyncio.FIRST_COMPLETED
        )
        for task in done:
            task.result()
    finally:
        with CancelScope(shield=True):
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


async def _receive_frames(
    websocket: WebSocket, container: Container, *, connection_id: uuid.UUID
) -> None:
    """持续接收并分发客户端入站帧。

    Args: websocket, container, connection_id。
    """
    session = container.session
    while True:
        frame = await websocket.receive()
        if frame["type"] == "websocket.disconnect":
            return
        connection = await container.connections.get(connection_id)
        if connection is None:  # pragma: no cover - 摘除与收帧竞争，极窄
            return
        message = _decode(frame.get("text"))
        if message is None:
            await connection.send(
                {"type": TYPE_ERROR, "message": "消息不是合法的 JSON 对象"}
            )
            continue
        await session.dispatch(connection, message)


async def _drive_credential_deadline(
    websocket: WebSocket,
    connections: ConnectionRegistry,
    connection_id: uuid.UUID,
    *,
    clock: Clock,
    deadline_waiter: DeadlineWaiter,
) -> None:
    """静默连接也按当前凭据期限提醒换票并到期关闭。

    Args: websocket, connections, connection_id, clock, deadline_waiter。
    """
    warned_expiry = None
    while True:
        connection = await connections.get(connection_id)
        if connection is None:
            return
        connection.credential_changed.clear()
        expires_at = connection.expires_at
        now = clock()
        if is_expired(connection, now=now):
            if connection.close is not None:
                await connection.close(CLOSE_TOKEN_EXPIRED)
            else:
                await websocket.close(code=CLOSE_TOKEN_EXPIRED)
            return
        if needs_reauth(connection, now=now) and warned_expiry != expires_at:
            await connection.send(
                {"type": TYPE_SYSTEM, "event": "reauth_required"}
            )
            warned_expiry = expires_at
        wake_at = (
            expires_at
            if warned_expiry == expires_at
            else expires_at - timedelta(seconds=connection.reauth_lead_s)
        )
        timeout_s = max(0.0, (wake_at - now).total_seconds())
        await deadline_waiter(connection.credential_changed, timeout_s)


async def _wait_for_deadline(
    credential_changed: asyncio.Event, timeout_s: float
) -> None:
    """等待凭据变更事件或超时到达。

    Args: credential_changed, timeout_s。
    """
    try:
        await asyncio.wait_for(credential_changed.wait(), timeout=timeout_s)
    except TimeoutError:
        return


def _offered_marker(websocket: WebSocket) -> str | None:
    """从请求头中提取受支持的子协议标记。

    Args: websocket。
    """
    raw = websocket.headers.get("sec-websocket-protocol")
    if not raw:
        return None
    for item in raw.split(","):
        cleaned = item.strip()
        if cleaned in SUBPROTOCOL_MARKERS:
            return cleaned
    return None


def _credential_from_subprotocols(
    websocket: WebSocket,
) -> tuple[str, str] | None:
    """从请求头子协议中提取标记与凭据对。

    Args: websocket。
    """
    raw = websocket.headers.get("sec-websocket-protocol")
    if not raw:
        return None
    offered = [item.strip() for item in raw.split(",") if item.strip()]
    if len(offered) < SUBPROTOCOL_COUNT:
        return None
    marker = offered[0]
    if marker not in SUBPROTOCOL_MARKERS:
        return None
    return marker, offered[1]


def _decode(raw: object) -> dict[str, object] | None:
    """将文本帧解析为字典对象。

    Args: raw。
    """
    if not isinstance(raw, str):
        return None
    try:
        message = json.loads(raw)
    except json.JSONDecodeError:
        return None
    if not isinstance(message, dict):
        return None
    return cast("dict[str, object]", message)

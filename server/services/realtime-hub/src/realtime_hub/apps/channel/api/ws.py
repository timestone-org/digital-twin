"""客户端 WebSocket 端点。

⚠ 鉴权路径与 HTTP 完全不同：凭据走**子协议**，`Authorization` 头上的
中间件对它不生效，闸 1 也认不出它——匿名可达性由边缘免认证 location 保证，
认证在这里完成（testing-standard-python.md §7.1 要求它单独测）。

握手约定：客户端把两个子协议一起报上来，第一个是标记、第二个是凭据

    Sec-WebSocket-Protocol: dt.auth, <access token>      ← 登录态
    Sec-WebSocket-Protocol: dt.public, <公开票据>        ← 公开链接（ADR-0021）

服务端**回客户端报过的那个标记**。⚠ 必须回一个客户端报过的值，否则浏览器判
握手失败；而回凭据本身等于把它写进响应头，会落进代理与浏览器的日志。
"""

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

# 与 access token 一起报上来的子协议标记，服务端回它
AUTH_SUBPROTOCOL = "dt.auth"
# 与公开票据一起报上来的子协议标记。⚠ 与上面分成两个而不是「先当 token 试、
# 不行再当票据试」：试探式的鉴权会让一次形状变化静默地走进另一条路径
PUBLIC_SUBPROTOCOL = "dt.public"
SUBPROTOCOL_MARKERS = (AUTH_SUBPROTOCOL, PUBLIC_SUBPROTOCOL)
# 握手不合法时的关闭码。⚠ 用 1008 而不是 4001：4001 的语义是「票过期了，
# 换一张再来」，而这里是「压根没给票」，客户端的处置完全不同
CLOSE_UNAUTHENTICATED = 1008
# 依赖不可达时的关闭码。⚠ 与 1008 分开：1008 的语义是「你不该连」，客户端据此
# 停止重连；而这里是我们自己查不到权限，它该退避后再来
CLOSE_DEPENDENCY_DOWN = 1013
# 握手要报的两个子协议：标记 + 凭据，缺一不可
SUBPROTOCOL_COUNT = 2

type DeadlineWaiter = Callable[[asyncio.Event, float], Awaitable[None]]


@router.websocket("/ws")
async def channel(
    websocket: WebSocket,
    container: Annotated[Container, Depends(get_container)],
) -> None:
    """一条客户端连接的完整生命周期。

    Args: websocket, container。
    """
    accepted = await _handshake(websocket, container)
    if accepted is None:
        return
    await _serve(websocket, container, accepted)


async def _serve(
    websocket: WebSocket, container: Container, handshake: Handshake
) -> None:
    """登记连接、跑收发循环、无论如何都摘干净。

    ⚠ `finally` 里的摘除不能省：不摘的话反向索引里留着一条已死的连接，
    之后每次扇出都往它上面发一次，而发送会抛在别人的推送路径上。

    Args: websocket, container, handshake。
    """

    close_lock = asyncio.Lock()
    is_closed = False

    async def _send_or_disconnect(call: Callable[[], Awaitable[None]]) -> None:
        if is_closed:
            raise WebSocketDisconnect(code=1000)
        try:
            await call()
        except RuntimeError:
            if is_closed:
                raise WebSocketDisconnect(code=1000) from None
            raise

    async def send(message: dict[str, object]) -> None:
        await _send_or_disconnect(lambda: websocket.send_json(message))

    async def send_frame(frame: str) -> None:
        # ⚠ 数据帧已经在扇出那一层编码过了，这里只负责发出去：再走一次
        # `send_json` 就等于把同一段 JSON 序列化两遍
        await _send_or_disconnect(lambda: websocket.send_text(frame))

    async def close_once(code: int) -> None:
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
    except AnonymousQuotaExceeded:  # pragma: no cover - 并发抢名额的窄窗口
        # ⚠ 名额在 accept 之前已经问过一次，走到这里的是两条并发握手抢同一个
        # 名额那个窄窗口——驱动不出来，但漏了它就是一次未捕获异常。关闭码仍用
        # 可重试的那一档
        await close_once(CLOSE_ANONYMOUS_QUOTA)
        return
    except WebSocketDisconnect:
        return
    # 复核任务与期限驱动共用幂等关闭口，避免并发二次关闭或关闭后再 send_json
    connection.close = close_once
    try:
        await _pump(websocket, container, connection_id=connection.id)
    except WebSocketDisconnect:
        pass
    finally:
        # ⚠ 退出前完成清理，不能留下仍持有数据库事务的后台任务。
        with CancelScope(shield=True):
            await session.close(connection.id)


async def _reject(
    websocket: WebSocket, *, code: int, subprotocol: str | None = None
) -> None:
    """升级后再发关闭帧，确保 Uvicorn 与浏览器收到精确关闭码。

    ⚠ RFC 6455 禁止握手前携带 WS 关闭帧；未 accept 时 close 会被 Uvicorn
    吞成 HTTP 403，浏览器仅见 1006，导致 1008/4003/4029/1013 全部失真。
    仅回显白名单协议标记，绝不回显凭据或未知子协议。

    Args: websocket, code, subprotocol。
    """
    raw_protocols = websocket.headers.get("sec-websocket-protocol")
    if subprotocol is not None or not raw_protocols:
        await websocket.accept(subprotocol=subprotocol)
    await websocket.close(code=code)


async def _handshake(
    websocket: WebSocket, container: Container
) -> Handshake | None:
    """验凭据并接受握手；不合法则在发送业务帧前以精确关闭码断开，返回 None。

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
    """按标记走对应的那条验证路径；不通过则关掉连接并返回 None。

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
        # ⚠ 与 1008 分开：撤回与「推送方还没对账到这枚新票据」在这里长得一样，
        # 而后者只要等一轮对账。合成 1008 会让刚发布的链接被客户端判成永久失败
        await _reject(
            websocket, code=CLOSE_PUBLIC_GRANT_REVOKED, subprotocol=marker
        )
    except UserCodesUnavailable:
        # ⚠ 与「票不对」分开：这是我们自己查不到权限，客户端该过一会儿再连。
        # 混成 1008 的话，一次 auth 抖动会让所有客户端认定自己没权限而不再
        # 重连，于是 auth 恢复了通道也不会自己回来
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
    """并行驱动入站帧与凭据期限，任一结束即停止另一支。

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
    """持续处理客户端帧；凭据期限由并行驱动负责。

    ⚠ 非文本帧或解不出的 JSON 只回一帧 error，连接继续收帧。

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
            # ⚠ 4001：票过期了，客户端该换票重连，而不是当成网络故障重试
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
    """等到凭据被替换或当前截止点到达。

    Args: credential_changed, timeout_s。
    """
    try:
        await asyncio.wait_for(credential_changed.wait(), timeout=timeout_s)
    except TimeoutError:
        return


def _offered_marker(websocket: WebSocket) -> str | None:
    """从请求头中提取已识别的协议标记，不回显凭据或未知子协议。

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
    """从 `Sec-WebSocket-Protocol` 里取出「标记 + 凭据」。

    ⚠ 只认「标记之后的那一个」这种固定形状，不做模糊匹配：把任意看着像凭据
    的子协议都当票收，会让一个拼错的协议名变成静默的鉴权绕过尝试。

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
    """把一帧文本解成动作字典；解不出返回 None。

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

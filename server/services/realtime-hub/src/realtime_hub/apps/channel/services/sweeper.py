"""周期性复核匿名连接授权并关闭失效连接。"""

import asyncio
import contextlib

from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from realtime_hub.apps.channel.services.connections import (
    Connection,
    ConnectionRegistry,
)
from realtime_hub.apps.channel.services.grants import PublicGrantRegistry
from realtime_hub.apps.channel.services.session import (
    CLOSE_PUBLIC_GRANT_REVOKED,
    CLOSE_TOKEN_EXPIRED,
    is_expired,
)

_logger = get_logger("realtime.sweeper")

CLOSE_TIMEOUT_S = 1.0  # 关闭匿名连接超时秒数


class PublicConnectionSweeper:
    """定期复核并断开失效的匿名连接。"""

    def __init__(
        self,
        *,
        connections: ConnectionRegistry,
        grants: PublicGrantRegistry,
        interval_s: float,
    ) -> None:
        """初始化匿名连接复核器依赖。Args: connections, grants, interval_s。"""
        self._connections = connections
        self._grants = grants
        self._interval_s = interval_s
        self._task: asyncio.Task[None] | None = None
        self._stopped = asyncio.Event()

    async def start(self) -> None:
        """幂等启动后台复核任务。"""
        if self._task is not None:
            return
        self._stopped.clear()
        self._task = asyncio.create_task(
            self._run(), name="realtime-public-sweeper"
        )

    async def stop(self) -> None:
        """停止后台复核任务并等待退出。"""
        task = self._task
        if task is None:
            return
        self._task = None
        self._stopped.set()
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task

    async def _run(self) -> None:
        """按周期持续执行匿名连接复核。"""
        while not self._stopped.is_set():
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(
                    self._stopped.wait(), timeout=self._interval_s
                )
            if self._stopped.is_set():
                return
            try:
                await self.sweep_once()
            except Exception as error:
                _logger.error(
                    "public_sweep_failed",
                    "匿名连接复核失败，下一轮再来",
                    error_type=type(error).__name__,
                )

    async def sweep_once(self) -> int:
        """执行一轮匿名连接复核并返回关闭数量。"""
        anonymous = self._connections.anonymous()
        if not anonymous:
            return 0
        now = utcnow()
        expired = {item.id for item in anonymous if is_expired(item, now=now)}
        pending_hashes = frozenset(
            item.grant.ticket_hash
            for item in anonymous
            if item.id not in expired and item.grant is not None
        )
        alive = (
            await self._grants.alive(pending_hashes) if pending_hashes else {}
        )
        doomed: list[tuple[Connection, int]] = []
        for connection in anonymous:
            grant = connection.grant
            if grant is None:  # pragma: no cover  # anonymous() 已经筛过
                continue
            if connection.id in expired:
                doomed.append((connection, CLOSE_TOKEN_EXPIRED))
                continue
            if alive.get(grant.ticket_hash) != grant.topic:
                doomed.append((connection, CLOSE_PUBLIC_GRANT_REVOKED))
        closed = sum(
            await asyncio.gather(
                *(self._close(item, code) for item, code in doomed)
            )
        )
        if closed:
            _logger.info(
                "public_connections_closed",
                "复核后关掉了部分匿名连接",
                closed=closed,
                anonymous=len(anonymous),
            )
        return closed

    async def _close(self, connection: Connection, code: int) -> int:
        """摘除并限时关闭匿名连接。Args: connection, code。"""
        if connection.close is None:
            return 0
        removed = self._connections.remove(connection.id)
        if not removed:
            return 0
        try:
            async with asyncio.timeout(CLOSE_TIMEOUT_S):
                await connection.close(code)
        except TimeoutError:
            _logger.warning(
                "public_connection_close_timed_out",
                "关闭匿名连接超时，已摘除",
            )
            return 0
        except Exception as error:
            _logger.warning(
                "public_connection_close_failed",
                "关闭匿名连接失败，已跳过",
                error_type=type(error).__name__,
            )
            return 0
        finally:
            connection.credential_changed.set()
        return 1

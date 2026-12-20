"""提供 OPC UA 地址空间分页浏览与游标管理能力。"""

import asyncio
import contextlib
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Protocol, cast
from uuid import uuid4

from asyncua import Client, ua

from collector_server.apps.collect.drivers.base import (
    BrowseContinuationInvalid,
    BrowsePageTooLarge,
)
from collector_server.apps.collect.drivers.opcua.mapping import node_id_of
from collector_server.clock import Clock
from collectwire import DEFAULT_BROWSE_LIMIT, MAX_BROWSE_LIMIT
from lib.logging import get_logger

MAX_BROWSE_CURSORS = 32  # 单会话浏览游标上限
MAX_BUFFERED_REFERENCES = 20_000  # 单会话缓存引用上限
BROWSE_CURSOR_TTL_MS = 60_000  # 浏览游标有效期毫秒数
_logger = get_logger("collect.driver.opcua.browse")


class BrowseSession(Protocol):
    """定义分页浏览依赖的会话接口。"""

    async def browse(
        self, parameters: ua.BrowseParameters
    ) -> list[ua.BrowseResult]:
        """浏览指定节点的首批引用。Args: parameters。"""
        ...

    async def browse_next(
        self, parameters: ua.BrowseNextParameters
    ) -> list[ua.BrowseResult]:
        """续读或释放浏览游标。Args: parameters。"""
        ...


@dataclass(frozen=True)
class _Cursor:
    """保存单个浏览游标的状态。"""

    parent: str | None
    limit: int
    expires_ms: int
    point: bytes | None
    references: tuple[ua.ReferenceDescription, ...] = ()


@dataclass(frozen=True)
class ReferencePage:
    """表示一页节点引用描述与续读游标。"""

    references: Sequence[ua.ReferenceDescription]
    continuation_token: str | None


class BrowsePager:
    """管理按页浏览及续读游标生命周期。"""

    def __init__(
        self,
        client: Client,
        *,
        clock: Clock,
        timeout_s: float,
        release_timeout_s: float,
    ) -> None:
        """初始化分页浏览管理器。

        Args: client, clock, timeout_s, release_timeout_s。
        """
        self._session = cast(BrowseSession, client.uaclient)
        self._clock = clock
        self._timeout_s = timeout_s
        self._release_timeout_s = release_timeout_s
        self._cursors: dict[str, _Cursor] = {}
        self._cleanup_task: asyncio.Task[None] | None = None

    async def page(
        self,
        parent: str | None,
        *,
        limit: int = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> ReferencePage:
        """按页获取节点引用并支持续读。

        Args: parent, limit, continuation_token。
        """
        if not 1 <= limit <= MAX_BROWSE_LIMIT:
            raise ValueError("浏览页大小必须在 1 到 500 之间")
        await self._prune()
        cursor = self._take(parent, limit, continuation_token)
        if cursor is not None and cursor.references:
            return await self._split(cursor, cursor.references)
        if cursor is None:
            await self._make_room()
        point = cursor.point if cursor is not None else None
        try:
            async with asyncio.timeout(self._timeout_s):
                results = await self._request(parent, limit, point)
        except BaseException as error:
            await self._release_points([point] if point else [])
            if isinstance(error, ua.uaerrors.BadContinuationPointInvalid):
                raise BrowseContinuationInvalid(
                    "设备浏览游标已失效，请刷新文件夹重新浏览"
                ) from error
            raise
        if not results:
            return ReferencePage((), None)
        try:
            return await self._result_page(results[0], parent, limit)
        except BaseException:
            await self._release_points([point] if point else [])
            raise

    async def _result_page(
        self,
        result: ua.BrowseResult,
        parent: str | None,
        limit: int,
    ) -> ReferencePage:
        """校验浏览响应并构造分页结果。

        Args: result, parent, limit。
        """
        try:
            result.StatusCode.check()
        except Exception as error:
            await self._release_points(
                [result.ContinuationPoint] if result.ContinuationPoint else []
            )
            if isinstance(error, ua.uaerrors.BadContinuationPointInvalid):
                raise BrowseContinuationInvalid(
                    "设备浏览游标已失效，请刷新文件夹重新浏览"
                ) from error
            raise
        state = _Cursor(
            parent,
            limit,
            self._clock() + BROWSE_CURSOR_TTL_MS,
            result.ContinuationPoint,
        )
        return await self._split(state, result.References)

    def _take(
        self, parent: str | None, limit: int, token: str | None
    ) -> _Cursor | None:
        """取出并校验与请求参数匹配的游标。

        Args: parent, limit, token。
        """
        if token is None:
            return None
        cursor = self._cursors.get(token)
        if cursor is None or cursor.parent != parent or cursor.limit != limit:
            raise BrowseContinuationInvalid(
                "浏览游标已失效，请刷新文件夹重新浏览"
            )
        return self._cursors.pop(token)

    async def _request(
        self,
        parent: str | None,
        limit: int,
        point: bytes | None,
    ) -> list[ua.BrowseResult]:
        """向会话发起浏览或续读请求。

        Args: parent, limit, point。
        """
        if point:
            return await self._session.browse_next(
                ua.BrowseNextParameters(
                    ContinuationPoints=[ua.ByteString(point)],
                    ReleaseContinuationPoints=cast(ua.Boolean, False),
                )
            )
        description = ua.BrowseDescription(
            NodeId_=(
                ua.NodeId(ua.Int32(ua.ObjectIds.ObjectsFolder))
                if parent is None
                else node_id_of(parent)
            ),
            BrowseDirection_=ua.BrowseDirection.Forward,
            ReferenceTypeId=ua.NodeId(
                ua.Int32(ua.ObjectIds.HierarchicalReferences)
            ),
            IncludeSubtypes=cast(ua.Boolean, True),
            ResultMask=ua.UInt32(ua.BrowseResultMask.All),
        )
        return await self._session.browse(
            ua.BrowseParameters(
                View=ua.ViewDescription(
                    Timestamp=cast(ua.UtcTime, ua.get_win_epoch())
                ),
                NodesToBrowse=[description],
                RequestedMaxReferencesPerNode=ua.UInt32(limit),
            )
        )

    async def _split(
        self,
        cursor: _Cursor,
        references: Sequence[ua.ReferenceDescription],
    ) -> ReferencePage:
        """切分当前页引用并登记后续游标。

        Args: cursor, references。
        """
        buffered = sum(len(item.references) for item in self._cursors.values())
        if len(references) + buffered > MAX_BUFFERED_REFERENCES:
            await self._release_points([cursor.point] if cursor.point else [])
            raise BrowsePageTooLarge(
                "设备返回的单层节点超过浏览容量，请选择更小文件夹或导入点表"
            )
        taken = references[: cursor.limit]
        remaining = tuple(references[cursor.limit :])
        token = None
        if remaining or cursor.point:
            try:
                await self._make_room()
            except BaseException:
                await self._release_points(
                    [cursor.point] if cursor.point else []
                )
                raise
            token = uuid4().hex
            self._cursors[token] = replace(
                cursor,
                references=remaining,
                expires_ms=self._clock() + BROWSE_CURSOR_TTL_MS,
            )
            if self._cleanup_task is None or self._cleanup_task.done():
                self._cleanup_task = asyncio.create_task(self._expire())
        return ReferencePage(taken, token)

    async def _make_room(self) -> None:
        """在游标数量达上限时回收最早游标。"""
        while len(self._cursors) >= MAX_BROWSE_CURSORS:
            oldest = next(iter(self._cursors))
            await self.release(oldest)

    async def release(self, token: str) -> None:
        """释放指定续读游标。

        Args: token。
        """
        cursor = self._cursors.pop(token, None)
        if cursor is not None and cursor.point:
            await self._release_points([cursor.point])

    async def _prune(self) -> None:
        """清理已过期的游标并释放其资源。"""
        expired = [
            token
            for token, cursor in self._cursors.items()
            if cursor.expires_ms <= self._clock()
        ]
        cursors = [self._cursors.pop(token) for token in expired]
        await self._release_points(
            [cursor.point for cursor in cursors if cursor.point]
        )

    async def _expire(self) -> None:
        """定时清理到期的游标记录。"""
        while self._cursors:
            next_expiry = min(
                cursor.expires_ms for cursor in self._cursors.values()
            )
            await asyncio.sleep(
                max(0.001, (next_expiry - self._clock()) / 1000)
            )
            await self._prune()

    async def _release_points(self, points: list[bytes]) -> None:
        """批量释放远程浏览续读点。

        Args: points。
        """
        if not points:
            return
        try:
            async with asyncio.timeout(self._release_timeout_s):
                await self._session.browse_next(
                    ua.BrowseNextParameters(
                        ContinuationPoints=[
                            ua.ByteString(point) for point in points
                        ],
                        ReleaseContinuationPoints=cast(ua.Boolean, True),
                    )
                )
        except Exception as error:
            _logger.warning(
                "browse_release_failed",
                "浏览续读点释放失败",
                error_type=type(error).__name__,
            )

    async def close(self) -> None:
        """停止清理并释放会话持有的全部游标。"""
        task, self._cleanup_task = self._cleanup_task, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        points = [
            cursor.point for cursor in self._cursors.values() if cursor.point
        ]
        self._cursors.clear()
        await self._release_points(points)

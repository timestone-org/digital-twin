"""提供基于专属线程池与连接复用的异步 TDengine 客户端。"""

from __future__ import annotations

import asyncio
import math
import queue
import threading
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Protocol
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from lib.db.dialects.protocol import DEFAULT_POOL, PoolProfile
from lib.db.timeseries.tdengine_driver import (
    TdengineColumnParam,
    TdengineConnectionProtocol,
    TdengineDriverProtocol,
    TdengineError,
    TdengineErrorKind,
    TdengineFieldProtocol,
    TdengineResultProtocol,
    TdengineStmt2Batch,
    TdengineStmt2Protocol,
    TdengineTagParam,
    TdengineValueKind,
    build_stmt2_params,
    classify_tdengine_error,
    datetime_to_us,
    load_taosws_driver,
    parse_tdengine_timestamp,
    quote_tdengine_ident,
    quote_tdengine_str,
    to_tdengine_error,
)
from lib.logging.logger import get_logger

_logger = get_logger("lib.db.tdengine")

_MAX_CACHED_STMTS = 16  # 单连接最多缓存的 STMT2 预编译语句句柄数


class _CloseableProtocol(Protocol):
    """定义支持关闭操作的资源最小接口。"""

    def close(self) -> None:
        """释放底层资源。"""
        ...


def _close_quietly(resource: _CloseableProtocol) -> None:
    """静默关闭底层连接或预编译句柄并忽略关闭异常。Args: resource。"""
    try:
        resource.close()
    except Exception:
        _logger.debug("tdengine_resource_close_ignored", "关闭驱动句柄忽略异常")


def _empty_stmt2_cache() -> dict[str, TdengineStmt2Protocol]:
    """返回空的 STMT2 预编译句柄缓存字典。"""
    return {}


@dataclass
class _PooledConnection:
    """管理单个池化 WebSocket 连接、建连时刻与预编译 STMT2 句柄缓存。"""

    connection: TdengineConnectionProtocol
    created_monotonic_s: float
    stmt2_cache: dict[str, TdengineStmt2Protocol] = field(
        default_factory=_empty_stmt2_cache
    )

    def close_safely(self) -> None:
        """依次关闭全部已缓存的 STMT2 句柄与物理连接。"""
        cached = list(self.stmt2_cache.values())
        self.stmt2_cache.clear()
        for statement in cached:
            _close_quietly(statement)
        _close_quietly(self.connection)


def _normalize_dsn(dsn: str, profile: PoolProfile) -> str:
    """向连接串补充缺省 UTC 时区与超时参数而不覆盖显式配置。

    Args: dsn, profile。
    """
    parts = urlsplit(dsn)
    existing = parse_qsl(parts.query, keep_blank_values=True)
    present_keys = {key.lower() for key, _ in existing}
    connect_timeout_s = max(1, math.ceil(profile.connect_timeout_s))
    statement_timeout_s = max(1, math.ceil(profile.statement_timeout_ms / 1000))
    defaults = (
        ("timezone", "UTC"),
        ("conn_timeout", str(connect_timeout_s)),
        ("read_timeout", str(statement_timeout_s)),
        ("write_timeout", str(statement_timeout_s)),
    )
    merged = list(existing)
    for key, value in defaults:
        if key not in present_keys:
            merged.append((key, value))
    return urlunsplit(
        (
            parts.scheme,
            parts.netloc,
            parts.path,
            urlencode(merged),
            parts.fragment,
        )
    )


def _should_discard_connection(kind: TdengineErrorKind) -> bool:
    """判断指定错误类别是否必须淘汰当前物理连接。Args: kind。"""
    return kind in (
        TdengineErrorKind.CONNECTION,
        TdengineErrorKind.TIMEOUT,
        TdengineErrorKind.AUTH,
        TdengineErrorKind.DATABASE_NOT_FOUND,
    )


def _read_query_rows(
    connection: TdengineConnectionProtocol, sql: str
) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
    """执行查询并返回列名元组与原始行元组列表。Args: connection, sql。"""
    result = connection.query(sql)
    columns = tuple(column.name() for column in result.fields)
    rows = [tuple(row) for row in result]
    return columns, rows


def _get_or_prepare_stmt2(
    pooled: _PooledConnection, sql: str
) -> TdengineStmt2Protocol:
    """从连接缓存获取或预编译指定 SQL 对应的 STMT2 句柄。Args: pooled, sql。"""
    statement = pooled.stmt2_cache.get(sql)
    if statement is not None:
        return statement
    if len(pooled.stmt2_cache) >= _MAX_CACHED_STMTS:
        oldest_sql = next(iter(pooled.stmt2_cache))
        _close_quietly(pooled.stmt2_cache.pop(oldest_sql))
    statement = pooled.connection.stmt2_statement()
    statement.prepare(sql)
    pooled.stmt2_cache[sql] = statement
    return statement


class AsyncTdengineClient:
    """提供有界并发、连接复用与 STMT2 批写的异步 TDengine 客户端。"""

    def __init__(
        self,
        *,
        dsn: str,
        profile: PoolProfile = DEFAULT_POOL,
        driver: TdengineDriverProtocol | None = None,
    ) -> None:
        """初始化异步客户端、规范化连接串并建立专属线程池与连接池。

        Args: dsn, profile, driver。
        """
        self._profile = profile
        self._dsn = _normalize_dsn(dsn, profile)
        self._driver = driver
        self._driver_lock = threading.Lock()
        self._default_timeout_s = (
            profile.connect_timeout_s + profile.statement_timeout_ms / 1000.0
        )
        max_workers = max(1, profile.pool_size)
        self._semaphore = asyncio.Semaphore(max_workers)
        self._pool: queue.LifoQueue[_PooledConnection] = queue.LifoQueue()
        self._executor = ThreadPoolExecutor(
            max_workers=max_workers, thread_name_prefix="tdengine-ws"
        )
        self._is_closed: bool = False

    async def query_rows(
        self, sql: str, *, timeout_s: float | None = None
    ) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
        """异步执行只读查询并返回列名元组与原始行元组列表。

        Args: sql, timeout_s。
        """
        return await self._run_in_pool(
            lambda abandoned: self._execute_read_sync(sql, abandoned),
            is_write=False,
            timeout_s=timeout_s,
        )

    async def query(
        self, sql: str, *, timeout_s: float | None = None
    ) -> list[dict[str, object]]:
        """异步执行只读 SQL 查询并返回按列名映射的行列表。

        Args: sql, timeout_s。
        """
        columns, rows = await self.query_rows(sql, timeout_s=timeout_s)
        return [dict(zip(columns, row, strict=True)) for row in rows]

    async def execute(self, sql: str, *, timeout_s: float | None = None) -> int:
        """异步执行单条 DDL 或写语句并返回影响行数。Args: sql, timeout_s。"""
        return await self._run_in_pool(
            lambda abandoned: self._execute_write_sync(sql, abandoned),
            is_write=True,
            timeout_s=timeout_s,
        )

    async def stmt2_insert(
        self,
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        *,
        timeout_s: float | None = None,
    ) -> int:
        """异步通过 STMT2 预编译协议批量写入多张子表数据并返回影响行数。

        Args: sql, batches, timeout_s。
        """
        self._ensure_open()
        if not batches:
            return 0
        snapshot = tuple(batches)
        return await self._run_in_pool(
            lambda abandoned: self._execute_stmt2_sync(
                sql, snapshot, abandoned
            ),
            is_write=True,
            timeout_s=timeout_s,
        )

    async def ping(self) -> bool:
        """检测 TDengine 节点连通性，客户端已关闭或不可达时返回 False。"""
        if self._is_closed:
            return False
        try:
            await self.query("SELECT SERVER_VERSION()")
        except Exception as error:
            _logger.warning(
                "tdengine_ping_failed", "TDengine 服务不可达", error=error
            )
            return False
        return True

    async def dispose(self) -> None:
        """关闭连接池内全部物理连接与预编译句柄并回收专属线程池。"""
        if self._is_closed:
            return
        self._is_closed = True
        await asyncio.to_thread(self._shutdown_resources)

    def _ensure_open(self) -> None:
        """校验客户端尚未关闭，已关闭时立即抛出连接异常。"""
        if self._is_closed:
            raise TdengineError(
                "TDengine 客户端已关闭",
                kind=TdengineErrorKind.CONNECTION,
                is_retryable=False,
            )

    def _resolve_driver(self) -> TdengineDriverProtocol:
        """按需线程安全初始化并返回底层驱动适配器。"""
        with self._driver_lock:
            if self._driver is None:
                self._driver = load_taosws_driver()
            return self._driver

    async def _run_in_pool[ResultT](
        self,
        operation: Callable[[threading.Event], ResultT],
        *,
        is_write: bool,
        timeout_s: float | None,
    ) -> ResultT:
        """在并发信号量与超时预算内通过专属线程池执行同步驱动操作。

        Args: operation, is_write, timeout_s。
        """
        self._ensure_open()
        budget_s = self._default_timeout_s if timeout_s is None else timeout_s
        abandoned = threading.Event()
        loop = asyncio.get_running_loop()
        try:
            async with asyncio.timeout(budget_s):
                async with self._semaphore:
                    self._ensure_open()
                    return await loop.run_in_executor(
                        self._executor, operation, abandoned
                    )
        except TimeoutError as error:
            abandoned.set()
            raise TdengineError(
                "TDengine 请求超时",
                kind=TdengineErrorKind.TIMEOUT,
                is_retryable=not is_write,
            ) from error
        except asyncio.CancelledError:
            abandoned.set()
            raise

    def _open_fresh_connection(self, *, is_write: bool) -> _PooledConnection:
        """建立一条新的物理连接并包装为池化连接对象。Args: is_write。"""
        try:
            connection = self._resolve_driver().connect(self._dsn)
        except Exception as error:
            raise to_tdengine_error(error, is_write=is_write) from error
        return _PooledConnection(
            connection=connection, created_monotonic_s=time.monotonic()
        )

    def _checkout_connection(
        self, *, is_write: bool
    ) -> tuple[_PooledConnection, bool]:
        """检出一条未过期连接或按需新建连接，并返回是否复用自连接池。

        Args: is_write。
        """
        now_s = time.monotonic()
        while True:
            try:
                pooled = self._pool.get_nowait()
            except queue.Empty:
                break
            if (
                now_s - pooled.created_monotonic_s
                >= self._profile.pool_recycle_s
            ):
                pooled.close_safely()
                continue
            return pooled, True
        return self._open_fresh_connection(is_write=is_write), False

    def _release_or_close(
        self, pooled: _PooledConnection, abandoned: threading.Event
    ) -> None:
        """在客户端正常且未放弃时归还连接，否则销毁连接。

        Args: pooled, abandoned。
        """
        if self._is_closed or abandoned.is_set():
            pooled.close_safely()
            return
        self._pool.put_nowait(pooled)

    def _execute_read_sync(
        self, sql: str, abandoned: threading.Event
    ) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
        """同步执行查询并在复用陈旧连接断开时执行最多一次重连重试。

        Args: sql, abandoned。
        """
        pooled, is_reused = self._checkout_connection(is_write=False)
        try:
            payload = _read_query_rows(pooled.connection, sql)
            self._release_or_close(pooled, abandoned)
            return payload
        except Exception as error:
            translated = to_tdengine_error(error, is_write=False)
            if _should_discard_connection(translated.kind):
                pooled.close_safely()
                if (
                    is_reused
                    and translated.kind is TdengineErrorKind.CONNECTION
                    and not self._is_closed
                    and not abandoned.is_set()
                ):
                    return self._retry_read_fresh_sync(sql, abandoned)
            else:
                self._release_or_close(pooled, abandoned)
            raise translated from error

    def _retry_read_fresh_sync(
        self, sql: str, abandoned: threading.Event
    ) -> tuple[tuple[str, ...], list[tuple[object, ...]]]:
        """使用全新连接对幂等只读查询执行单次重试。Args: sql, abandoned。"""
        fresh = self._open_fresh_connection(is_write=False)
        try:
            payload = _read_query_rows(fresh.connection, sql)
            self._release_or_close(fresh, abandoned)
            return payload
        except Exception as error:
            translated = to_tdengine_error(error, is_write=False)
            if _should_discard_connection(translated.kind):
                fresh.close_safely()
            else:
                self._release_or_close(fresh, abandoned)
            raise translated from error

    def _execute_write_sync(self, sql: str, abandoned: threading.Event) -> int:
        """同步执行写语句且绝不执行内部重试。Args: sql, abandoned。"""
        pooled, _ = self._checkout_connection(is_write=True)
        try:
            affected = int(pooled.connection.execute(sql))
            self._release_or_close(pooled, abandoned)
            return affected
        except Exception as error:
            translated = to_tdengine_error(error, is_write=True)
            if _should_discard_connection(translated.kind):
                pooled.close_safely()
            else:
                self._release_or_close(pooled, abandoned)
            raise translated from error

    def _execute_stmt2_sync(
        self,
        sql: str,
        batches: Sequence[TdengineStmt2Batch],
        abandoned: threading.Event,
    ) -> int:
        """同步执行带句柄复用的 STMT2 批写，出错时立即销毁句柄与连接。

        Args: sql, batches, abandoned。
        """
        try:
            bound = build_stmt2_params(self._resolve_driver(), batches)
        except Exception as error:
            raise to_tdengine_error(error, is_write=True) from error
        pooled, _ = self._checkout_connection(is_write=True)
        try:
            statement = _get_or_prepare_stmt2(pooled, sql)
            statement.bind(bound)
            affected = int(statement.execute())
            self._release_or_close(pooled, abandoned)
            return affected
        except Exception as error:
            pooled.close_safely()
            raise to_tdengine_error(error, is_write=True) from error

    def _shutdown_resources(self) -> None:
        """等待在途线程退出并关闭连接池内全部残留连接。"""
        self._executor.shutdown(wait=True)
        while True:
            try:
                pooled = self._pool.get_nowait()
            except queue.Empty:
                break
            pooled.close_safely()


__all__ = [
    "AsyncTdengineClient",
    "TdengineColumnParam",
    "TdengineConnectionProtocol",
    "TdengineDriverProtocol",
    "TdengineError",
    "TdengineErrorKind",
    "TdengineFieldProtocol",
    "TdengineResultProtocol",
    "TdengineStmt2Batch",
    "TdengineStmt2Protocol",
    "TdengineTagParam",
    "TdengineValueKind",
    "classify_tdengine_error",
    "datetime_to_us",
    "parse_tdengine_timestamp",
    "quote_tdengine_ident",
    "quote_tdengine_str",
]

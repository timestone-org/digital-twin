"""西门子 S7 只读直连驱动；第三方协议知识隔离在 drivers/s7/ 内。

安全与调度策略对齐 ADR-0056：
- 复用 `COLLECT_PLC_READ_ENABLED` 与 `COLLECT_PLC_ALLOWED_ENDPOINTS` 白名单；
- 每台 PLC 独立会话、单连接单飞（`_io_lock`）、全局共享 `plc` 并发信号量；
- 协议层零内部重试，断线重连仅由 `SourceSession` 控制；
- 租约失效时 `revoke()` 立即阻断后续 PLC 网络请求；
- 本期只读（`is_write_supported=False`），`write()` 保留标准扩展接缝。
"""

import asyncio
from collections.abc import Callable, Sequence

from collector_server.apps.collect.drivers.base import (
    BrowseItem,
    BrowseNotSupported,
    BrowsePage,
    DriverCapabilities,
    DriverConnection,
    DriverNotConnected,
    ErrorCategory,
    PointSpec,
    Sample,
    SubscribeResult,
    ValueSink,
    WriteNotSupported,
)
from collector_server.apps.collect.drivers.s7.address import (
    S7AddressInvalid,
    S7Point,
    parse_point,
)
from collector_server.apps.collect.drivers.s7.batching import (
    ReadBatch,
    build_batches,
)
from collector_server.apps.collect.drivers.s7.client import (
    S7AreaAccessRejected,
    S7AuthRejected,
    S7Client,
    S7TransportFailure,
    Snap7AsyncAdapter,
)
from collector_server.apps.collect.drivers.s7.mapping import decode_value
from collector_server.clock import utc_now_ms
from collectwire import DEFAULT_BROWSE_LIMIT
from collectwire.s7 import (
    MIN_S7_POLL_INTERVAL_MS,
    S7ConfigInvalid,
    S7Options,
    parse_s7_endpoint,
)
from lib.logging import get_logger

CAPABILITIES = DriverCapabilities(
    is_subscribe_supported=False,
    is_browse_supported=False,
    is_write_supported=False,
    minimum_poll_interval_ms=MIN_S7_POLL_INTERVAL_MS,
    is_empty_source_connection_supported=False,
)
_logger = get_logger("collect.s7")

ClientFactory = Callable[[DriverConnection, S7Options], S7Client]


def _authorized_target(connection: DriverConnection) -> tuple[str, int]:
    host, port, target = parse_s7_endpoint(connection.endpoint)
    if not connection.is_network_access_enabled:
        raise S7ConfigInvalid("PLC 只读采集未在采集进程启用")
    if target not in connection.allowed_endpoints:
        raise S7ConfigInvalid("PLC 目标未列入采集进程白名单")
    return host, port


def build_client(connection: DriverConnection, options: S7Options) -> S7Client:
    """校验授权目标并构建禁内部重试的 S7 异步客户端。

    Args: connection, options。
    """
    host, port = _authorized_target(connection)
    return Snap7AsyncAdapter(
        host=host,
        port=port,
        options=options,
        request_timeout_s=connection.timeouts.request_s,
    )


class S7Driver:
    """每个西门子 S7 数据源一条异步会话、单连接最多一个在途读请求。"""

    def __init__(
        self,
        *,
        connection: DriverConnection,
        client: S7Client | None = None,
        client_factory: ClientFactory = build_client,
    ) -> None:
        self._connection = connection
        self._config_error: S7ConfigInvalid | None = None
        try:
            self._options = S7Options.from_options(connection.options)
        except S7ConfigInvalid as error:
            self._config_error = error
            self._options = S7Options()
        self._client = client
        self._client_factory = client_factory
        self._points: dict[str, S7Point] = {}
        self._io_lock = asyncio.Lock()
        self._last_transport_error: BaseException | None = None
        self._is_revoked = False
        self._poll_sequence = 0
        self._batch_polled_at: dict[tuple[str, int, int], int] = {}

    def revoke(self) -> None:
        """租约失效时立即阻止后续 PLC 请求。"""
        self._is_revoked = True

    @property
    def capabilities(self) -> DriverCapabilities:
        return CAPABILITIES

    def load_points(self, points: Sequence[PointSpec]) -> int:
        if self._config_error is not None:
            raise self._config_error
        parsed: dict[str, S7Point] = {}
        max_bytes = self._max_read_bytes()
        for point in points:
            try:
                resolved = parse_point(point)
                if resolved.byte_size > max_bytes:
                    raise S7AddressInvalid("点位字节宽度超过单次 PDU 读取上限")
                parsed[point.point_code] = resolved
            except S7AddressInvalid:
                _logger.error(
                    "s7_point_rejected",
                    "西门子 S7 点位寻址串不合法，该点将上报 bad 质量",
                    point_code=point.point_code,
                )
        self._points = parsed
        self._poll_sequence = 0
        self._batch_polled_at.clear()
        return len(parsed)

    async def connect(self) -> None:
        if self._is_revoked:
            raise DriverNotConnected("采集租约已经失效")
        if self._config_error is not None:
            raise self._config_error
        _authorized_target(self._connection)
        if self._connection.username or self._connection.password:
            raise S7ConfigInvalid("西门子 S7 采集不接受账号与口令")
        if self._client is None:
            self._client = self._client_factory(self._connection, self._options)
        limiter = self._connection.request_limiter
        acquired = False
        try:
            if limiter is not None:
                await limiter.acquire()
                acquired = True
            if self._is_revoked:
                raise DriverNotConnected("采集租约已经失效")
            async with asyncio.timeout(self._connection.timeouts.connect_s):
                await self._client.connect()
        except BaseException:
            await self._client.disconnect()
            self._client = None
            raise
        finally:
            if limiter is not None and acquired:
                limiter.release()
        self._last_transport_error = None

    async def disconnect(self) -> None:
        if self._client is not None:
            await self._client.disconnect()

    async def healthcheck(self) -> None:
        if self._last_transport_error is not None:
            error, self._last_transport_error = self._last_transport_error, None
            raise error
        if self._client is None or not self._client.is_connected():
            raise DriverNotConnected("西门子 S7 连接已断开")

    async def subscribe(
        self, points: Sequence[PointSpec], on_value: ValueSink
    ) -> SubscribeResult:
        del points, on_value
        raise BrowseNotSupported("西门子 S7 采集不支持订阅")

    async def unsubscribe(self, point_codes: Sequence[str]) -> int:
        del point_codes
        return 0

    async def read_many(
        self, point_codes: Sequence[str]
    ) -> list[Sample | None]:
        now = utc_now_ms()
        result: dict[str, Sample | None] = {
            code: (None, now, "bad")
            for code in point_codes
            if code not in self._points
        }
        selected = [
            self._points[code]
            for code in dict.fromkeys(point_codes)
            if code in self._points
        ]
        batches = build_batches(
            selected,
            max_bytes=self._max_read_bytes(),
            max_gap_bytes=self._options.max_gap_bytes,
        )
        if not batches:
            return [result.get(code) for code in point_codes]
        selected_batches = self._select_batches(batches)
        if len(selected_batches) < len(batches):
            _logger.warning(
                "s7_cycle_overloaded",
                "S7 PLC 读取批次超过单轮预算，其余批次顺延至后续轮次",
                batch_count=len(batches),
                budget=len(selected_batches),
            )
        for batch in selected_batches:
            await self._read_into(batch, result)
        return [result.get(code) for code in point_codes]

    def _select_batches(self, batches: Sequence[ReadBatch]) -> list[ReadBatch]:
        """按最久未轮询优先挑出单轮预算内的批次，避免靠后 DB 块饿死。

        Args: batches。
        """
        limited = min(len(batches), self._options.max_requests_per_cycle)
        ordered = sorted(
            enumerate(batches),
            key=lambda item: (
                self._batch_polled_at.get(
                    (item[1].area, item[1].db_number, item[1].offset), 0
                ),
                item[0],
            ),
        )
        chosen = [batch for _, batch in ordered[:limited]]
        for batch in chosen:
            self._poll_sequence += 1
            self._batch_polled_at[
                (batch.area, batch.db_number, batch.offset)
            ] = self._poll_sequence
        return chosen

    async def write(self, point_code: str, value: object) -> None:
        """本期只读占位；未来开放受控写值时在此接编码器与 `write_area`。

        Args: point_code, value。
        """
        del point_code, value
        raise WriteNotSupported("西门子 S7 采集驱动当前仅支持只读")

    async def browse(self, parent: str | None) -> list[BrowseItem]:
        del parent
        raise BrowseNotSupported("西门子 S7 协议不支持在线浏览地址空间")

    async def browse_page(
        self,
        parent: str | None,
        *,
        limit: int = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        del parent, limit, continuation_token
        raise BrowseNotSupported("西门子 S7 协议不支持在线浏览地址空间")

    async def release_browse(self, continuation_token: str) -> None:
        del continuation_token

    def classify_error(self, error: BaseException) -> ErrorCategory:
        if isinstance(error, S7AuthRejected):
            return "auth"
        if isinstance(error, (S7AddressInvalid, S7ConfigInvalid, ValueError)):
            return "config"
        return "transient"

    def _max_read_bytes(self) -> int:
        negotiated = (
            self._client.pdu_length() if self._client is not None else None
        )
        return self._options.max_read_bytes(negotiated)

    async def _read_into(
        self, batch: ReadBatch, result: dict[str, Sample | None]
    ) -> None:
        try:
            raw = await self._bounded_read(batch)
        except (
            S7TransportFailure,
            S7AuthRejected,
            OSError,
            TimeoutError,
        ) as error:
            self._last_transport_error = error
            _mark_batch_bad(batch, result, utc_now_ms())
            return
        except S7AreaAccessRejected:
            _logger.warning(
                "s7_batch_rejected",
                "PLC 拒绝读取目标存储区，本批点位标为 bad 质量",
                area=batch.area,
                db_number=batch.db_number,
                offset=batch.offset,
                size=batch.size,
            )
            _mark_batch_bad(batch, result, utc_now_ms())
            return
        now = utc_now_ms()
        for point in batch.points:
            relative = point.byte_offset - batch.offset
            try:
                value = decode_value(point, raw, relative)
            except (OverflowError, ValueError):
                result[point.point_code] = (None, now, "bad")
                continue
            result[point.point_code] = (value, now, "good")

    async def _bounded_read(self, batch: ReadBatch) -> bytes:
        async with self._io_lock:
            limiter = self._connection.request_limiter
            if limiter is not None:
                await limiter.acquire()
            try:
                if self._is_revoked:
                    raise DriverNotConnected("采集租约已经失效")
                if self._client is None:
                    raise DriverNotConnected("西门子 S7 连接尚未建立")
                return await asyncio.wait_for(
                    self._client.read_area(
                        batch.area, batch.db_number, batch.offset, batch.size
                    ),
                    timeout=self._connection.timeouts.request_s,
                )
            finally:
                if limiter is not None:
                    limiter.release()


def _mark_batch_bad(
    batch: ReadBatch, result: dict[str, Sample | None], failed_at: int
) -> None:
    """只把本轮实际发过请求却失败的批次标为 bad。

    Args: batch, result, failed_at。
    """
    for point in batch.points:
        result[point.point_code] = (None, failed_at, "bad")

"""提供只读 Modbus TCP 数据源采集驱动能力。"""

import asyncio
import ipaddress
from collections.abc import Awaitable, Sequence
from typing import Any, Protocol, cast
from urllib.parse import urlsplit

from pymodbus.client import AsyncModbusTcpClient
from pymodbus.exceptions import ModbusException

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
from collector_server.apps.collect.drivers.modbus_tcp.address import (
    AddressInvalid,
    ModbusPoint,
    parse_point,
)
from collector_server.apps.collect.drivers.modbus_tcp.batching import (
    ReadBatch,
    build_batches,
)
from collector_server.apps.collect.drivers.modbus_tcp.mapping import (
    Order,
    decode_registers,
)
from collector_server.clock import utc_now_ms
from collectwire import DEFAULT_BROWSE_LIMIT
from lib.logging import get_logger

CAPABILITIES = DriverCapabilities(  # 驱动能力声明
    is_subscribe_supported=False,
    is_browse_supported=False,
    is_write_supported=False,
    minimum_poll_interval_ms=1000,
    is_empty_source_connection_supported=False,
)
MAX_REGISTERS = 125  # 单次读取寄存器上限
MAX_BITS = 2000  # 单次读取位数量上限
MAX_BATCH_CACHE_ENTRIES = 16  # 读批次缓存条目上限
KNOWN_OPTIONS = frozenset(  # 支持的连接配置项
    {
        "byte_order",
        "device_id",
        "max_bits_per_request",
        "max_registers_per_request",
        "max_requests_per_cycle",
        "word_order",
    }
)
_logger = get_logger("collect.modbus_tcp")


class ModbusClient(Protocol):
    """定义驱动依赖的最小异步客户端接口。"""

    async def connect(self) -> bool:
        """建立客户端连接。"""
        ...

    def close(self) -> None:
        """关闭客户端连接。"""
        ...

    def read_coils(self, address: int, **kwargs: object) -> Awaitable[Any]:
        """读取线圈位状态。Args: address, kwargs。"""
        ...

    def read_discrete_inputs(
        self, address: int, **kwargs: object
    ) -> Awaitable[Any]:
        """读取离散输入位状态。Args: address, kwargs。"""
        ...

    def read_holding_registers(
        self, address: int, **kwargs: object
    ) -> Awaitable[Any]:
        """读取保持寄存器值。Args: address, kwargs。"""
        ...

    def read_input_registers(
        self, address: int, **kwargs: object
    ) -> Awaitable[Any]:
        """读取输入寄存器值。Args: address, kwargs。"""
        ...


def _client_for_target(
    host: str, port: int, connection: DriverConnection
) -> ModbusClient:
    """按已校验的主机与端口创建 Modbus TCP 异步客户端。

    Args: host, port, connection。
    """
    return cast(
        ModbusClient,
        AsyncModbusTcpClient(
            host,
            port=port,
            timeout=connection.timeouts.request_s,
            retries=0,
            reconnect_delay=0,
        ),
    )


def build_client(connection: DriverConnection) -> ModbusClient:
    """按受控目标地址创建异步客户端。

    Args: connection。
    """
    host, port = _authorized_target(connection)
    return _client_for_target(host, port, connection)


def _authorized_target(connection: DriverConnection) -> tuple[str, int]:
    """校验目标地址及采集白名单并返回主机与端口。

    Args: connection。
    """
    host, port, target = _endpoint(connection.endpoint)
    try:
        ipaddress.ip_address(host)
    except ValueError as error:
        raise AddressInvalid("Modbus TCP 目标必须是明确的 IP 地址") from error
    if not connection.is_network_access_enabled:
        raise AddressInvalid("PLC 只读采集未在采集进程启用")
    if target not in connection.allowed_endpoints:
        raise AddressInvalid("PLC 目标未列入采集进程白名单")
    return host, port


def _endpoint(value: str) -> tuple[str, int, str]:
    """解析并校验 Modbus TCP 端点地址。

    Args: value。
    """
    endpoint = urlsplit(value)
    if (
        endpoint.scheme != "modbus.tcp"
        or endpoint.hostname is None
        or endpoint.username is not None
        or endpoint.password is not None
        or endpoint.path not in ("", "/")
        or endpoint.query
        or endpoint.fragment
    ):
        raise AddressInvalid("Endpoint 必须是 modbus.tcp://host:port")
    try:
        port = endpoint.port
    except ValueError as error:
        raise AddressInvalid("Modbus TCP 端口不合法") from error
    if port is None:
        raise AddressInvalid("Modbus TCP Endpoint 必须明确指定端口")
    return endpoint.hostname, port, endpoint.netloc


class ModbusTcpDriver:
    """管理单个 Modbus TCP 数据源的连接与只读采集。"""

    def __init__(
        self,
        *,
        connection: DriverConnection,
        client: ModbusClient | None = None,
    ) -> None:
        """初始化驱动实例及连接参数。

        Args: connection, client。
        """
        self._connection = connection
        self._config_error: AddressInvalid | None = None
        try:
            self._options = _Options(connection)
        except AddressInvalid as error:
            self._config_error = error
            self._options = _Options.defaults()
        self._client = client
        self._points: dict[str, ModbusPoint] = {}
        self._batch_cache: dict[tuple[str, ...], tuple[ReadBatch, ...]] = {}
        self._io_lock = asyncio.Lock()
        self._last_transport_error: BaseException | None = None
        self._is_revoked = False
        self._poll_sequence = 0
        self._batch_polled_at: dict[tuple[str, int], int] = {}

    def revoke(self) -> None:
        """撤销采集授权并阻止后续请求。"""
        self._is_revoked = True

    @property
    def capabilities(self) -> DriverCapabilities:
        """返回驱动支持的能力声明。"""
        return CAPABILITIES

    def load_points(self, points: Sequence[PointSpec]) -> int:
        """加载并校验待采集点位列表。

        Args: points。
        """
        if self._config_error is not None:
            raise self._config_error
        parsed: dict[str, ModbusPoint] = {}
        for point in points:
            try:
                resolved = parse_point(point)
                limit = (
                    self._options.max_bits
                    if resolved.area in ("coil", "discrete")
                    else self._options.max_registers
                )
                if resolved.width > limit:
                    raise AddressInvalid("点位宽度超过单次读取上限")
                parsed[point.point_code] = resolved
            except AddressInvalid:
                _logger.error(
                    "modbus_point_rejected",
                    "Modbus TCP 点位寻址串不合法，该点将上报 bad 质量",
                    point_code=point.point_code,
                )
        self._points = parsed
        self._batch_cache.clear()
        self._poll_sequence = 0
        self._batch_polled_at.clear()
        return len(parsed)

    async def connect(self) -> None:
        """建立与目标数据源的采集连接。"""
        if self._is_revoked:
            raise DriverNotConnected("采集租约已经失效")
        if self._config_error is not None:
            raise self._config_error
        host, port = _authorized_target(self._connection)
        if self._connection.username or self._connection.password:
            raise AddressInvalid("Modbus TCP 首版不接受账号口令")
        if self._client is None:
            self._client = _client_for_target(host, port, self._connection)
        limiter = self._connection.request_limiter
        acquired = False
        try:
            if limiter is not None:
                await limiter.acquire()
                acquired = True
            if self._is_revoked:
                raise DriverNotConnected("采集租约已经失效")
            async with asyncio.timeout(self._connection.timeouts.connect_s):
                if not await self._client.connect():
                    raise ConnectionError("Modbus TCP 连接失败")
        except BaseException:
            self._client.close()
            self._client = None
            raise
        finally:
            if limiter is not None and acquired:
                limiter.release()
        self._batch_cache.clear()
        self._last_transport_error = None

    async def disconnect(self) -> None:
        """关闭当前数据源连接。"""
        if self._client is not None:
            self._client.close()

    async def healthcheck(self) -> None:
        """检查当前连接状态与最近故障。"""
        if self._last_transport_error is not None:
            error, self._last_transport_error = self._last_transport_error, None
            raise error
        if self._client is None or not is_client_connected(self._client):
            raise DriverNotConnected("Modbus TCP 连接已断开")

    async def subscribe(
        self, points: Sequence[PointSpec], on_value: ValueSink
    ) -> SubscribeResult:
        """拒绝订阅请求。

        Args: points, on_value。
        """
        del points, on_value
        raise BrowseNotSupported("Modbus TCP 不支持订阅")

    async def unsubscribe(self, point_codes: Sequence[str]) -> int:
        """处理退订请求并返回零。

        Args: point_codes。
        """
        del point_codes
        return 0

    async def read_many(
        self, point_codes: Sequence[str]
    ) -> list[Sample | None]:
        """批量读取点位采样值；空列表执行连接探测。

        Args: point_codes。
        """
        if not point_codes:
            await self._probe()
            return []
        now = utc_now_ms()
        result: dict[str, Sample | None] = {
            code: (None, now, "bad")
            for code in point_codes
            if code not in self._points
        }
        batches = self._batches_for(point_codes)
        if not batches:
            return [result.get(code) for code in point_codes]
        selected_batches = self._select_batches(batches)
        if len(selected_batches) < len(batches):
            _logger.warning(
                "modbus_cycle_overloaded",
                "PLC 读取批次超过单轮预算，其余批次顺延至后续轮次",
                batch_count=len(batches),
                budget=len(selected_batches),
            )
        for batch in selected_batches:
            await self._read_into(batch, result)
        return [result.get(code) for code in point_codes]

    def _batches_for(self, point_codes: Sequence[str]) -> tuple[ReadBatch, ...]:
        """按点位编码顺序查找或构建并缓存读取批次。

        Args: point_codes。
        """
        key = tuple(
            code for code in dict.fromkeys(point_codes) if code in self._points
        )
        if not key:
            return ()
        cached = self._batch_cache.get(key)
        if cached is not None:
            return cached
        batches = build_batches(
            [self._points[code] for code in key],
            max_registers=self._options.max_registers,
            max_bits=self._options.max_bits,
        )
        if len(self._batch_cache) >= MAX_BATCH_CACHE_ENTRIES:
            del self._batch_cache[next(iter(self._batch_cache))]
        self._batch_cache[key] = batches
        return batches

    async def _probe(self) -> None:
        """校验连接状态并对已加载点位执行可达性探测。"""
        if self._is_revoked:
            raise DriverNotConnected("采集租约已经失效")
        if self._last_transport_error is not None:
            raise self._last_transport_error
        if self._client is None or not is_client_connected(self._client):
            raise DriverNotConnected("Modbus TCP 连接已断开")
        if not self._points:
            return
        batches = self._batches_for(tuple(self._points))
        if not batches:
            return
        try:
            response = await self._bounded_request(batches[0])
            _response_values(response, batches[0].area)
        except (ModbusException, OSError, TimeoutError) as error:
            self._last_transport_error = error
            raise

    def _select_batches(self, batches: Sequence[ReadBatch]) -> list[ReadBatch]:
        """按轮询公平性选取本轮预算内的读取批次。

        Args: batches。
        """
        limited = min(len(batches), self._options.max_requests_per_cycle)
        ordered = sorted(
            enumerate(batches),
            key=lambda item: (
                self._batch_polled_at.get((item[1].area, item[1].offset), 0),
                item[0],
            ),
        )
        chosen = [batch for _, batch in ordered[:limited]]
        for batch in chosen:
            self._poll_sequence += 1
            self._batch_polled_at[(batch.area, batch.offset)] = (
                self._poll_sequence
            )
        return chosen

    async def write(self, point_code: str, value: object) -> None:
        """拒绝写值请求。

        Args: point_code, value。
        """
        del point_code, value
        raise WriteNotSupported("Modbus TCP 采集驱动只读")

    async def browse(self, parent: str | None) -> list[BrowseItem]:
        """拒绝地址空间浏览请求。

        Args: parent。
        """
        del parent
        raise BrowseNotSupported("Modbus 没有可浏览的地址空间")

    async def browse_page(
        self,
        parent: str | None,
        *,
        limit: int = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """拒绝分页浏览请求。

        Args: parent, limit, continuation_token。
        """
        del parent, limit, continuation_token
        raise BrowseNotSupported("本协议没有地址空间")

    async def release_browse(self, continuation_token: str) -> None:
        """忽略浏览游标释放请求。

        Args: continuation_token。
        """
        del continuation_token

    def classify_error(self, error: BaseException) -> ErrorCategory:
        """将采集异常归类为错误类别。

        Args: error。
        """
        if isinstance(error, (AddressInvalid, ValueError)):
            return "config"
        return "transient"

    async def _read_into(
        self, batch: ReadBatch, result: dict[str, Sample | None]
    ) -> None:
        """读取单个批次并写入采样结果表。

        Args: batch, result。
        """
        try:
            response = await self._bounded_request(batch)
            values = _response_values(response, batch.area)
        except (ModbusException, OSError, TimeoutError) as error:
            self._last_transport_error = error
            _mark_batch_bad(batch, result, utc_now_ms())
            return
        except ValueError:
            _mark_batch_bad(batch, result, utc_now_ms())
            return
        now = utc_now_ms()
        for point in batch.points:
            start = point.offset - batch.offset
            try:
                value = _decode(point, values, start, self._options)
            except (OverflowError, ValueError):
                result[point.point_code] = (None, now, "bad")
                continue
            result[point.point_code] = (value, now, "good")

    async def _bounded_request(self, batch: ReadBatch) -> Any:
        """在并发与超时限制内执行单批读取。

        Args: batch。
        """
        async with self._io_lock:
            limiter = self._connection.request_limiter
            if limiter is not None:
                await limiter.acquire()
            try:
                if self._is_revoked:
                    raise DriverNotConnected("采集租约已经失效")
                return await asyncio.wait_for(
                    self._request(batch),
                    timeout=self._connection.timeouts.request_s,
                )
            finally:
                if limiter is not None:
                    limiter.release()

    def _request(self, batch: ReadBatch) -> Awaitable[Any]:
        """按批次区域发起底层读取请求。

        Args: batch。
        """
        if self._client is None:
            raise DriverNotConnected("Modbus TCP 连接尚未建立")
        args = {
            "count": batch.count,
            "device_id": self._options.device_id,
        }
        if batch.area == "coil":
            return self._client.read_coils(batch.offset, **args)
        if batch.area == "discrete":
            return self._client.read_discrete_inputs(batch.offset, **args)
        if batch.area == "holding":
            return self._client.read_holding_registers(batch.offset, **args)
        return self._client.read_input_registers(batch.offset, **args)


class _Options:
    """封装并校验 Modbus TCP 连接选项。"""

    def __init__(self, connection: DriverConnection) -> None:
        """解析并校验数据源连接选项。

        Args: connection。
        """
        options = connection.options
        unknown = sorted(set(options) - KNOWN_OPTIONS)
        if unknown:
            raise AddressInvalid(
                f"未知 Modbus TCP 连接参数：{', '.join(unknown)}"
            )
        self.device_id = _integer(options, "device_id", 1, 0, 247)
        self.max_registers = _integer(
            options, "max_registers_per_request", 120, 1, MAX_REGISTERS
        )
        self.max_bits = _integer(
            options, "max_bits_per_request", 512, 1, MAX_BITS
        )
        self.max_requests_per_cycle = _integer(
            options, "max_requests_per_cycle", 2, 1, 8
        )
        self.byte_order: Order = _order(options.get("byte_order", "big"))
        self.word_order: Order = _order(options.get("word_order", "big"))

    @classmethod
    def defaults(cls) -> "_Options":
        """返回默认连接参数占位实例。"""
        return cls(DriverConnection(endpoint="modbus.tcp://127.0.0.1:502"))


def _integer(
    options: object, key: str, default: int, minimum: int, maximum: int
) -> int:
    """解析并校验整数范围连接参数。

    Args: options, key, default, minimum, maximum。
    """
    mapping = cast(dict[str, str], options)
    try:
        value = int(mapping.get(key, str(default)))
    except ValueError as error:
        raise AddressInvalid(f"{key} 必须是整数") from error
    if not minimum <= value <= maximum:
        raise AddressInvalid(f"{key} 超出允许范围")
    return value


def _order(value: str) -> Order:
    """校验并返回字节序或字序取值。

    Args: value。
    """
    if value == "big":
        return "big"
    if value == "little":
        return "little"
    raise AddressInvalid("byte_order/word_order 只能是 big 或 little")


def _response_values(response: Any, area: str) -> list[int] | list[bool]:
    """校验响应状态并提取寄存器或位值列表。

    Args: response, area。
    """
    if bool(response.isError()):
        raise ValueError("PLC 返回 Modbus 异常响应")
    raw = response.bits if area in ("coil", "discrete") else response.registers
    if not isinstance(raw, list):
        raise ValueError("PLC 返回了未知响应形状")
    return cast(list[int] | list[bool], raw)


def is_client_connected(client: object) -> bool:
    """判断客户端对象是否处于已连接状态。

    Args: client。
    """
    return bool(getattr(client, "connected", False))


def _mark_batch_bad(
    batch: ReadBatch, result: dict[str, Sample | None], failed_at: int
) -> None:
    """将指定批次内全部点位标记为坏质量。

    Args: batch, result, failed_at。
    """
    for point in batch.points:
        result[point.point_code] = (None, failed_at, "bad")


def _decode(
    point: ModbusPoint,
    values: list[int] | list[bool],
    start: int,
    options: _Options,
) -> object:
    """将原始响应值解码为点位业务值。

    Args: point, values, start, options。
    """
    if point.kind == "bool":
        if start >= len(values):
            raise ValueError("Modbus 位响应数量不足")
        return bool(values[start])
    registers = [int(value) for value in values[start : start + point.width]]
    return decode_registers(
        point,
        registers,
        byte_order=options.byte_order,
        word_order=options.word_order,
    )

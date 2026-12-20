"""HTTP 出站请求、时钟与并发协调的受控假件。"""

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import dataclass, field

import httpx

from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    PointSpec,
    RequestLimiter,
)
from collector_server.apps.collect.drivers.http.driver import HttpDriver
from collectwire import DataType

ENDPOINT = "http://127.0.0.1:18080/data"  # 测试数据接口地址
TOKEN_ENDPOINT = "http://127.0.0.1:18081/token"  # 测试令牌接口地址
NOW_MS = 1_787_544_300_000  # 测试固定毫秒时间戳
SECRET = "http-test-credential"  # 测试用口令凭证
USER = "test-user"  # 测试用认证用户名
Handler = Callable[[httpx.Request], httpx.Response | Awaitable[httpx.Response]]


@dataclass
class Clock:
    """提供可手动推进的测试时钟。"""

    now_s: float = 100

    def __call__(self) -> float:
        """返回当前模拟时钟秒数。"""
        return self.now_s


@dataclass(frozen=True)
class HttpSetup:
    """封装构建 HTTP 驱动所需的测试连接配置。"""

    options: Mapping[str, str] = field(default_factory=dict[str, str])
    username: str | None = None
    password: str | None = None
    endpoint: str = ENDPOINT
    allowed_endpoints: frozenset[str] = frozenset(
        {"http://127.0.0.1:18080", "http://127.0.0.1:18081"}
    )
    is_enabled: bool = True
    limiter: RequestLimiter | None = None


def driver_for(
    handler: Handler, setup: HttpSetup | None = None, clock: Clock | None = None
) -> HttpDriver:
    """创建绑定受控传输处理器与时钟的 HTTP 驱动。

    Args: handler, setup, clock。
    """
    options = setup or HttpSetup()
    driver = HttpDriver(
        connection=DriverConnection(
            endpoint=options.endpoint,
            options=options.options,
            username=options.username,
            password=options.password,
            is_network_access_enabled=options.is_enabled,
            allowed_endpoints=options.allowed_endpoints,
            request_limiter=options.limiter,
        ),
        transport=httpx.MockTransport(handler),
        clock_ms=lambda: NOW_MS,
        clock=clock or Clock(),
    )
    driver.load_points([point()])
    return driver


def point(
    code: str = "value",
    address: str = "/value",
    kind: DataType | None = "float",
) -> PointSpec:
    """构造测试用 HTTP 点位定义。

    Args: code, address, kind。
    """
    return PointSpec(code, address, 1000, kind)


@dataclass
class RecordingHandler:
    """按序返回预设响应并记录全部出站请求的处理器。"""

    responses: list[httpx.Response] = field(
        default_factory=lambda: [httpx.Response(200, json={"value": 21.5})]
    )
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])

    def __call__(self, request: httpx.Request) -> httpx.Response:
        """记录请求并返回对应序号的预设响应。

        Args: request。
        """
        self.requests.append(request)
        return self.responses[
            min(len(self.requests) - 1, len(self.responses) - 1)
        ]


@dataclass
class GatedHandler:
    """可阻塞与观测并发峰值的异步请求处理器。"""

    entered: asyncio.Queue[httpx.Request] = field(
        default_factory=asyncio.Queue[httpx.Request]
    )
    released: asyncio.Event = field(default_factory=asyncio.Event)
    cancelled: asyncio.Event = field(default_factory=asyncio.Event)
    requests: list[httpx.Request] = field(default_factory=list[httpx.Request])
    active: int = 0
    peak: int = 0

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        """记录并发状态并等待放行后返回响应。

        Args: request。
        """
        self.requests.append(request)
        self.active += 1
        self.peak = max(self.peak, self.active)
        self.entered.put_nowait(request)
        try:
            await self.released.wait()
            return httpx.Response(200, json={"value": 21.5})
        except asyncio.CancelledError:
            self.cancelled.set()
            raise
        finally:
            self.active -= 1


class TrackingLimiter:
    """记录并发许可占用峰值的限流器假件。"""

    def __init__(self, capacity: int = 1) -> None:
        """初始化限流容量与并发计数状态。

        Args: capacity。
        """
        self.semaphore = asyncio.Semaphore(capacity)
        self.queued = asyncio.Event()
        self.active = 0
        self.peak = 0

    async def acquire(self) -> bool:
        """获取请求许可并更新并发峰值。"""
        self.queued.set()
        await self.semaphore.acquire()
        self.active += 1
        self.peak = max(self.peak, self.active)
        return True

    def release(self) -> None:
        """归还请求许可并递减活跃计数。"""
        self.active -= 1
        self.semaphore.release()


class ChunkedBody(httpx.AsyncByteStream):
    """按固定分块异步产出字节流并跟踪关闭状态的响应体。"""

    def __init__(self, chunks: tuple[bytes, ...]) -> None:
        """初始化待产出的数据分块元组。

        Args: chunks。
        """
        self.chunks = chunks
        self.is_closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """按顺序异步产出全部数据分块。"""
        for chunk in self.chunks:
            yield chunk

    async def aclose(self) -> None:
        """标记异步字节流已关闭。"""
        self.is_closed = True

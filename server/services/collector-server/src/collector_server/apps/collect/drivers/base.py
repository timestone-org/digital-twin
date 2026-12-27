"""定义协议无关的采集驱动接口与数据结构。"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal, Protocol

from collector_server.apps.collect.errors import CollectError
from collectwire import (
    DEFAULT_BROWSE_LIMIT,
    REASON_DRIVER_NOT_CONNECTED,
    REASON_POINT_NOT_LOADED,
    REASON_WRITE_REJECTED,
    DataType,
)
from timeseries import Quality

# 点位值同步回调（零 await）：点位编码、值、毫秒时间戳、质量
ValueSink = Callable[[str, object, int, Quality], None]

# 单次采样结果：值、毫秒时间戳、质量
Sample = tuple[object, int, Quality]

# 驱动异常分类：可重试或不可重试类别
ErrorCategory = Literal["transient", "config", "auth"]


class DriverError(CollectError):
    """表示采集驱动层异常的基类。"""

    reason: str = "driver_failed"


class BrowseNotSupported(DriverError):
    """表示当前协议不支持地址空间浏览。"""

    reason: str = "browse_unsupported"


class BrowseContinuationInvalid(DriverError):
    """表示浏览游标无效或已失效。"""

    reason: str = "browse_continuation_invalid"


class BrowsePageTooLarge(DriverError):
    """表示单页浏览结果超出允许容量。"""

    reason: str = "browse_page_too_large"


class WriteNotSupported(DriverError):
    """表示当前协议或连接不支持下发写值。"""

    reason: str = "write_unsupported"


class WriteRejected(DriverError):
    """表示目标设备已拒绝本次写值请求。"""

    reason: str = REASON_WRITE_REJECTED


class PointNotLoaded(DriverError):
    """表示指定点位尚未登记至驱动。"""

    reason: str = REASON_POINT_NOT_LOADED


class DriverNotConnected(DriverError):
    """表示驱动会话尚未建立或已断开。"""

    reason: str = REASON_DRIVER_NOT_CONNECTED


@dataclass(frozen=True)
class DriverCapabilities:
    """描述采集驱动支持的协议能力。"""

    is_subscribe_supported: bool
    is_browse_supported: bool
    is_write_supported: bool
    minimum_poll_interval_ms: int = 50
    is_empty_source_connection_supported: bool = True


@dataclass(frozen=True)
class DriverTimeouts:
    """定义驱动各类跨进程调用的超时预算。"""

    connect_s: float = 5.0
    request_s: float = 3.0
    browse_s: float = 10.0


class RequestLimiter(Protocol):
    """定义跨数据源共享的在途请求限流接口。"""

    async def acquire(self) -> bool:
        """申请一次在途请求配额。"""
        ...

    def release(self) -> None:
        """释放一次在途请求配额。"""
        ...


@dataclass(frozen=True, repr=False)
class DriverConnection:
    """描述建立采集驱动会话所需的连接输入与凭据。"""

    endpoint: str
    options: Mapping[str, str] = field(default_factory=dict[str, str])
    username: str | None = None
    password: str | None = None
    timeouts: DriverTimeouts = field(default_factory=DriverTimeouts)
    request_limiter: RequestLimiter | None = None
    is_network_access_enabled: bool = False
    allowed_endpoints: frozenset[str] = frozenset()


@dataclass(frozen=True)
class PointSpec:
    """描述交由驱动处理的点位采集规格。"""

    point_code: str
    address: str
    sampling_interval_ms: int
    data_type: DataType | None = None


@dataclass(frozen=True)
class BrowseItem:
    """描述地址空间浏览结果中的单个节点。"""

    address: str
    name: str
    has_children: bool
    is_variable: bool
    data_type: DataType | None = None


@dataclass(frozen=True)
class BrowsePage:
    """描述地址空间的单页浏览结果及续读游标。"""

    items: tuple[BrowseItem, ...]
    continuation_token: str | None = None


@dataclass(frozen=True)
class RejectedPoint:
    """描述订阅时被拒绝的点位及原因。"""

    point_code: str
    detail: str


@dataclass(frozen=True)
class SubscribeResult:
    """描述一次点位订阅的接受与拒绝结果。"""

    accepted: tuple[str, ...]
    rejected: tuple[RejectedPoint, ...]


class Driver(Protocol):
    """定义单个协议采集驱动的对内契约接口。"""

    @property
    def capabilities(self) -> DriverCapabilities:
        """返回驱动支持的协议能力。"""
        ...

    def load_points(self, points: Sequence[PointSpec]) -> int:
        """登记待采集点位并返回可读取点位数量。

        Args: points。
        """
        ...

    async def connect(self) -> None:
        """建立采集驱动会话连接。"""
        ...

    async def disconnect(self) -> None:
        """断开采集驱动会话连接并释放资源。"""
        ...

    def revoke(self) -> None:
        """在租约失效或停止时撤销驱动继续发起现场请求的资格。"""
        ...

    async def healthcheck(self) -> None:
        """探测当前采集会话的连通健康状态。"""
        ...

    async def subscribe(
        self, points: Sequence[PointSpec], on_value: ValueSink
    ) -> SubscribeResult:
        """订阅点位并在值变化时触发回调。

        Args: points, on_value。
        """
        ...

    async def unsubscribe(self, point_codes: Sequence[str]) -> int:
        """退订指定点位并返回实际退订数量。

        Args: point_codes。
        """
        ...

    async def read_many(
        self, point_codes: Sequence[str]
    ) -> Sequence[Sample | None]:
        """按输入顺序批量读取指定点位采样值。

        Args: point_codes。
        """
        ...

    async def write(self, point_code: str, value: object) -> None:
        """向指定点位下发写值。

        Args: point_code, value。
        """
        ...

    async def browse(self, parent: str | None) -> list[BrowseItem]:
        """浏览指定父节点下的地址空间节点。

        Args: parent。
        """
        ...

    async def browse_page(
        self,
        parent: str | None,
        *,
        limit: int = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """按页浏览指定父节点下的地址空间节点。

        Args: parent, limit, continuation_token。
        """
        ...

    async def release_browse(self, continuation_token: str) -> None:
        """释放不再使用的浏览续读游标。

        Args: continuation_token。
        """
        ...

    def classify_error(self, error: BaseException) -> ErrorCategory:
        """将驱动异常归类为错误类别。

        Args: error。
        """
        ...

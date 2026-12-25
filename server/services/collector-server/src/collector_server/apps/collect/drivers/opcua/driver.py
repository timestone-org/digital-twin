"""提供 OPC UA 会话管理、点位登记与读写浏览能力。"""

import asyncio
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import cast

from asyncua import Client, Node, ua
from asyncua.common.subscription import Subscription, SubscriptionHandler
from asyncua.ua.uaerrors import (
    BadNotWritable,
    BadTypeMismatch,
    BadUserAccessDenied,
)

from collector_server.apps.collect.drivers.base import (
    BrowseItem,
    BrowsePage,
    BrowsePageTooLarge,
    DriverCapabilities,
    DriverConnection,
    DriverNotConnected,
    ErrorCategory,
    PointNotLoaded,
    PointSpec,
    RejectedPoint,
    Sample,
    SubscribeResult,
    ValueSink,
    WriteRejected,
)
from collector_server.apps.collect.drivers.opcua import mapping
from collector_server.apps.collect.drivers.opcua.browse import BrowsePager
from collector_server.apps.collect.drivers.opcua.connection import (
    build_client,
    close_session,
    open_session,
)
from collector_server.apps.collect.drivers.opcua.initial import read_initial
from collector_server.apps.collect.drivers.opcua.notifier import (
    DataChangeNotifier,
)
from collector_server.apps.collect.drivers.opcua.recovery import (
    SubscriptionRecovery,
)
from collector_server.apps.collect.drivers.opcua.security import (
    fingerprint_of,
    open_secure_session,
)
from collector_server.apps.collect.drivers.opcua.write import (
    build_write_value,
    resolve_variant_type,
)
from collector_server.clock import Clock, utc_now_ms
from collectwire import DEFAULT_BROWSE_LIMIT, DataType
from lib.logging import get_logger

_logger = get_logger("collect.driver.opcua")

CAPABILITIES = DriverCapabilities(  # 驱动能力声明
    is_subscribe_supported=True,
    is_browse_supported=True,
    is_write_supported=True,
)

MIN_PUBLISH_INTERVAL_MS = 100  # 订阅发布周期下限
QUEUE_SIZE = 1  # 监视项服务端队列长度
MAX_NODES_PER_READ = 100  # 单次批量请求节点上限

ClientFactory = Callable[[DriverConnection], Client]


@dataclass(frozen=True)
class ResolvedPoint:
    """寻址串解析成功的点位。"""

    point: PointSpec
    node_id: ua.NodeId


def resolve_points(
    points: Sequence[PointSpec],
) -> tuple[list[ResolvedPoint], list[RejectedPoint]]:
    """解析点位寻址串并拆分有效与被拒点位。

    Args: points。
    """
    resolved: list[ResolvedPoint] = []
    rejected: list[RejectedPoint] = []
    for point in points:
        try:
            node_id = mapping.node_id_of(point.address)
        except ua.UaError as error:
            rejected.append(RejectedPoint(point.point_code, str(error)))
        else:
            resolved.append(ResolvedPoint(point=point, node_id=node_id))
    return resolved, rejected


def group_by_interval(
    resolved: Sequence[ResolvedPoint],
) -> list[tuple[int, list[ResolvedPoint]]]:
    """按采样周期对已解析点位分组。

    Args: resolved。
    """
    groups: dict[int, list[ResolvedPoint]] = {}
    for item in resolved:
        groups.setdefault(item.point.sampling_interval_ms, []).append(item)
    return sorted(groups.items())


def publish_interval_ms(resolved: Sequence[ResolvedPoint]) -> int:
    """计算受下限约束的目标发布周期。

    Args: resolved。
    """
    fastest = min(item.point.sampling_interval_ms for item in resolved)
    return max(fastest, MIN_PUBLISH_INTERVAL_MS)


def merge_handles(
    batch: Sequence[ResolvedPoint], handles: Sequence[object]
) -> tuple[dict[str, int], list[RejectedPoint]]:
    """将订阅响应归类为有效句柄与被拒点位。

    Args: batch, handles。
    """
    accepted: dict[str, int] = {}
    rejected: list[RejectedPoint] = []
    for index, item in enumerate(batch):
        handle = handles[index] if index < len(handles) else None
        code = item.point.point_code
        if isinstance(handle, int):
            accepted[code] = handle
        else:
            rejected.append(RejectedPoint(code, _reason_of(handle)))
    return accepted, rejected


def _reason_of(handle: object) -> str:
    """将非句柄响应项转换为拒绝原因文本。

    Args: handle。
    """
    if isinstance(handle, ua.StatusCode):
        return handle.name
    return "no_handle"


def align_samples(
    point_codes: Sequence[str],
    queried: Sequence[str],
    values: Sequence[ua.DataValue],
    *,
    now_ms: int,
) -> list[Sample]:
    """按请求顺序对齐读取结果并为缺失点位填充坏质量。

    Args: point_codes, queried, values, now_ms。
    """
    got: dict[str, Sample] = {}
    for code, value in zip(queried, values, strict=False):
        got[code] = (
            value.Value.Value if value.Value is not None else None,
            mapping.timestamp_ms_of(value, fallback_ms=now_ms),
            mapping.quality_of(value.StatusCode),
        )
    return [got.get(code, (None, now_ms, "bad")) for code in point_codes]


def browse_items(
    descriptions: Sequence[ua.ReferenceDescription],
) -> list[BrowseItem]:
    """将节点引用描述转换为浏览条目。

    Args: descriptions。
    """
    items: list[BrowseItem] = []
    for description in descriptions:
        address = description.NodeId.to_string()
        is_variable = description.NodeClass == ua.NodeClass.Variable
        items.append(
            BrowseItem(
                address=address,
                name=description.BrowseName.Name or address,
                has_children=not is_variable,
                is_variable=is_variable,
            )
        )
    return items


async def typed_items(
    client: Client, items: list[BrowseItem], *, timeout_s: float
) -> list[BrowseItem]:
    """为浏览条目批量补充变量值类型。

    Args: client, items, timeout_s。
    """
    addresses = [item.address for item in items if item.is_variable]
    if not addresses:
        return items
    found = await data_types_of(client, addresses, timeout_s=timeout_s)
    return [
        (
            replace(item, data_type=found.get(item.address))
            if item.is_variable
            else item
        )
        for item in items
    ]


async def data_types_of(
    client: Client, addresses: Sequence[str], *, timeout_s: float
) -> dict[str, DataType]:
    """批量查询变量节点的值类型映射。

    Args: client, addresses, timeout_s。
    """
    found: dict[str, DataType] = {}
    try:
        for start in range(0, len(addresses), MAX_NODES_PER_READ):
            batch = addresses[start : start + MAX_NODES_PER_READ]
            nodes = [
                client.get_node(mapping.node_id_of(address))
                for address in batch
            ]
            async with asyncio.timeout(timeout_s):
                values = await client.read_attributes(
                    nodes, ua.AttributeIds.DataType
                )
            found.update(mapping.data_types_of(batch, values))
    except Exception as error:
        _logger.warning(
            "browse_data_types_unread",
            "这一层的值类型没读到，建点位时不预选类型",
            error_type=type(error).__name__,
        )
    return found


class OpcuaDriver:
    """管理单个数据源的 OPC UA 采集会话。"""

    def __init__(
        self,
        *,
        connection: DriverConnection,
        client_factory: ClientFactory = build_client,
        clock: Clock = utc_now_ms,
        pki_dir: Path | None = None,
    ) -> None:
        """初始化驱动配置与会话状态。

        Args: connection, client_factory, clock, pki_dir。
        """
        self._connection = connection
        self._factory = client_factory
        self._clock = clock
        self._pki_dir = pki_dir
        self._client: Client | None = None
        self._browser: BrowsePager | None = None
        self._subscription: Subscription | None = None
        self._publish_interval_ms: int | None = None
        self._notifier: DataChangeNotifier | None = None
        self._points: dict[str, PointSpec] = {}
        self._handles: dict[str, int] = {}
        self._recovery = SubscriptionRecovery(batch_size=MAX_NODES_PER_READ)

    @property
    def capabilities(self) -> DriverCapabilities:
        """返回驱动支持的能力声明。"""
        return CAPABILITIES

    def load_points(self, points: Sequence[PointSpec]) -> int:
        """整体替换已登记的点位配置表。

        Args: points。
        """
        self._points = {point.point_code: point for point in points}
        return len(self._points)

    def _remember(self, points: Sequence[PointSpec]) -> None:
        """增量更新已登记的点位配置。Args: points。"""
        self._points.update({point.point_code: point for point in points})

    def classify_error(self, error: BaseException) -> ErrorCategory:
        """将采集异常分类为错误类别。

        Args: error。
        """
        return mapping.category_of(error)

    async def connect(self) -> None:
        """建立数据源采集会话。"""
        fingerprint = fingerprint_of(self._connection)
        client = self._factory(self._connection)
        if fingerprint is None:
            await open_session(client, self._connection.timeouts)
        else:
            await open_secure_session(
                client, self._connection, self._pki_dir, fingerprint
            )
        self._client = client
        self._browser = BrowsePager(
            client,
            clock=self._clock,
            timeout_s=self._connection.timeouts.browse_s,
            release_timeout_s=self._connection.timeouts.request_s,
        )

    async def disconnect(self) -> None:
        """断开会话并清理本地连接状态。"""
        browser, self._browser = self._browser, None
        client, self._client = self._client, None
        self._subscription = None
        self._publish_interval_ms = None
        self._notifier = None
        self._handles.clear()
        try:
            if browser is not None:
                await browser.close()
        finally:
            if client is not None:
                await close_session(client, self._connection.timeouts)

    async def healthcheck(self) -> None:
        """检查会话与订阅健康状态。"""
        client = self._require_client()
        async with asyncio.timeout(self._connection.timeouts.request_s):
            await client.check_connection()
        notifier = self._notifier
        if notifier is not None:
            notifier.check_subscription()
            await self._recovery.check(
                notifier.bad_quality,
                self.read_many,
                is_current=lambda code: self._notifier is notifier
                and code in self._handles,
            )

    async def subscribe(
        self, points: Sequence[PointSpec], on_value: ValueSink
    ) -> SubscribeResult:
        """订阅指定点位并补齐初值。Args: points, on_value。"""
        self._remember(points)
        resolved, rejected = resolve_points(points)
        if not resolved:
            return SubscribeResult(accepted=(), rejected=tuple(rejected))
        subscription = await self._ensure_subscription(resolved, on_value)
        accepted: list[str] = []
        for interval_ms, batch in group_by_interval(resolved):
            for start in range(0, len(batch), MAX_NODES_PER_READ):
                chunk = batch[start : start + MAX_NODES_PER_READ]
                taken, refused = await self._subscribe_batch(
                    subscription, chunk, interval_ms
                )
                accepted.extend(taken)
                rejected.extend(refused)
        return SubscribeResult(
            accepted=tuple(accepted), rejected=tuple(rejected)
        )

    async def unsubscribe(self, point_codes: Sequence[str]) -> int:
        """退订指定点位并返回实际退订数量。

        Args: point_codes。
        """
        subscription = self._subscription
        taken = [
            (code, handle)
            for code in point_codes
            if (handle := self._handles.pop(code, None)) is not None
        ]
        if subscription is None or not taken:
            return 0
        try:
            handles = [handle for _, handle in taken]
            for start in range(0, len(handles), MAX_NODES_PER_READ):
                chunk = handles[start : start + MAX_NODES_PER_READ]
                async with asyncio.timeout(self._connection.timeouts.request_s):
                    await subscription.unsubscribe(chunk)
        finally:
            if self._notifier is not None:
                for code, _ in taken:
                    self._notifier.forget(code)
        return len(taken)

    async def read_many(self, point_codes: Sequence[str]) -> list[Sample]:
        """批量读取点位并按请求顺序对齐结果。Args: point_codes。"""
        client = self._require_client()
        now_ms = self._clock()
        queried, nodes = self._nodes_for(point_codes)
        if not nodes:
            return [(None, now_ms, "bad") for _ in point_codes]
        read_codes: list[str] = []
        values: list[ua.DataValue] = []
        for start in range(0, len(nodes), MAX_NODES_PER_READ):
            end = start + MAX_NODES_PER_READ
            batch = nodes[start:end]
            async with asyncio.timeout(self._connection.timeouts.request_s):
                readings = await client.read_attributes(batch)
            if len(readings) != len(batch):
                _logger.warning(
                    "opcua_read_count_mismatch",
                    "OPC UA 回包数量与请求不符，该批点位标为 bad",
                    expected_count=len(batch),
                    received_count=len(readings),
                )
                continue
            read_codes.extend(queried[start:end])
            values.extend(readings)
        return align_samples(point_codes, read_codes, values, now_ms=now_ms)

    async def write(self, point_code: str, value: object) -> None:
        """向指定点位下发写值请求。

        Args: point_code, value。
        """
        client = self._require_client()
        node_id = mapping.node_id_of(self._point_of(point_code).address)
        try:
            async with asyncio.timeout(self._connection.timeouts.request_s):
                node = client.get_node(node_id)
                variant_type = await resolve_variant_type(node)
                payload = build_write_value(value, variant_type)
                await node.write_value(payload)
        except (BadNotWritable, BadTypeMismatch, BadUserAccessDenied) as error:
            raise WriteRejected("设备明确拒绝此写值请求") from error

    async def browse(self, parent: str | None) -> list[BrowseItem]:
        """浏览指定父节点下的全部直接条目。Args: parent。"""
        page = await self.browse_page(parent)
        if page.continuation_token is not None:
            await self.release_browse(page.continuation_token)
            raise BrowsePageTooLarge("目录需要分页，请升级浏览客户端后重新浏览")
        return list(page.items)

    async def browse_page(
        self,
        parent: str | None,
        *,
        limit: int = DEFAULT_BROWSE_LIMIT,
        continuation_token: str | None = None,
    ) -> BrowsePage:
        """分页浏览节点并补充本页变量类型。

        Args: parent, limit, continuation_token。
        """
        client = self._require_client()
        browser = self._browser
        if browser is None:
            raise DriverNotConnected("OPC UA 会话尚未建立")
        page = await browser.page(
            parent, limit=limit, continuation_token=continuation_token
        )
        try:
            items = await typed_items(
                client,
                browse_items(page.references),
                timeout_s=self._connection.timeouts.request_s,
            )
        except BaseException:
            if page.continuation_token is not None:
                await browser.release(page.continuation_token)
            raise
        return BrowsePage(tuple(items), page.continuation_token)

    async def release_browse(self, continuation_token: str) -> None:
        """释放未消费完的浏览游标。

        Args: continuation_token。
        """
        if self._browser is not None:
            await self._browser.release(continuation_token)

    async def _ensure_subscription(
        self, resolved: Sequence[ResolvedPoint], on_value: ValueSink
    ) -> Subscription:
        """确保订阅存在并按需调整发布周期。

        Args: resolved, on_value。
        """
        target_ms = self._target_publish_interval_ms(resolved)
        if self._subscription is not None and self._notifier is not None:
            if self._publish_interval_ms != target_ms:
                await self._update_publish_interval(
                    self._subscription, target_ms
                )
            return self._subscription
        client = self._require_client()
        self._notifier = DataChangeNotifier(sink=on_value, clock=self._clock)
        async with asyncio.timeout(self._connection.timeouts.request_s):
            self._subscription = await client.create_subscription(
                target_ms,
                cast("SubscriptionHandler", self._notifier),
            )
        self._publish_interval_ms = target_ms
        return self._subscription

    def _target_publish_interval_ms(
        self, resolved: Sequence[ResolvedPoint]
    ) -> int:
        """计算覆盖当前全部订阅点位的目标发布周期。

        Args: resolved。
        """
        intervals = [item.point.sampling_interval_ms for item in resolved]
        for code in self._handles:
            point = self._points.get(code)
            if point is not None:
                intervals.append(point.sampling_interval_ms)
        return max(min(intervals), MIN_PUBLISH_INTERVAL_MS)

    async def _update_publish_interval(
        self, subscription: Subscription, interval_ms: int
    ) -> None:
        """更新现有订阅的发布周期参数。

        Args: subscription, interval_ms。
        """
        client = self._require_client()
        current = subscription.parameters
        keepalive_count = max(int(client.get_keepalive_count(interval_ms)), 1)
        lifetime_count = max(
            int(current.RequestedLifetimeCount), keepalive_count * 3, 1
        )
        subscription_id = subscription.subscription_id or 0
        params = ua.ModifySubscriptionParameters(
            SubscriptionId=ua.UInt32(subscription_id),
            RequestedPublishingInterval=ua.Double(float(interval_ms)),
            RequestedLifetimeCount=ua.UInt32(lifetime_count),
            RequestedMaxKeepAliveCount=ua.UInt32(keepalive_count),
            MaxNotificationsPerPublish=ua.UInt32(
                int(current.MaxNotificationsPerPublish)
            ),
            Priority=ua.Byte(int(current.Priority)),
        )
        async with asyncio.timeout(self._connection.timeouts.request_s):
            await subscription.update(params)
        self._publish_interval_ms = interval_ms

    async def _subscribe_batch(
        self,
        subscription: Subscription,
        batch: Sequence[ResolvedPoint],
        interval_ms: int,
    ) -> tuple[list[str], list[RejectedPoint]]:
        """订阅同周期点位批次并触发初值读取。

        Args: subscription, batch, interval_ms。
        """
        client = self._require_client()
        nodes = [client.get_node(item.node_id) for item in batch]
        notifier = self._notifier
        if notifier is not None:
            for item in batch:
                notifier.stage(item.node_id.to_string(), item.point.point_code)
        try:
            async with asyncio.timeout(self._connection.timeouts.request_s):
                raw: object = await subscription.subscribe_data_change(
                    nodes,
                    queuesize=QUEUE_SIZE,
                    sampling_interval=ua.Duration(interval_ms),
                )
        except BaseException:
            if notifier is not None:
                for item in batch:
                    notifier.forget(item.point.point_code)
            raise
        accepted, rejected = merge_handles(batch, _as_sequence(raw))
        self._handles.update(accepted)
        if notifier is not None:
            for item in rejected:
                notifier.forget(item.point_code)
            notifier.confirm(list(accepted))
            await read_initial(
                list(accepted),
                read_many=self.read_many,
                notifier=notifier,
                batch_size=MAX_NODES_PER_READ,
            )
        return list(accepted), rejected

    def _nodes_for(
        self, point_codes: Sequence[str]
    ) -> tuple[list[str], list[Node]]:
        """将点位编码解析为可查询节点列表。

        Args: point_codes。
        """
        client = self._require_client()
        queried: list[str] = []
        nodes: list[Node] = []
        for code in point_codes:
            point = self._points.get(code)
            if point is None:
                continue
            try:
                node_id = mapping.node_id_of(point.address)
            except ua.UaError:
                continue
            queried.append(code)
            nodes.append(client.get_node(node_id))
        return queried, nodes

    def _point_of(self, point_code: str) -> PointSpec:
        """获取已登记的点位定义。

        Args: point_code。
        """
        point = self._points.get(point_code)
        if point is None:
            raise PointNotLoaded(f"点位未登记：{point_code}")
        return point

    def _require_client(self) -> Client:
        """获取已建立连接的客户端实例。"""
        if self._client is None:
            raise DriverNotConnected("OPC UA 会话尚未建立")
        return self._client


def _as_sequence(raw: object) -> Sequence[object]:
    """将单个或批量句柄响应统一为序列。

    Args: raw。
    """
    if isinstance(raw, list):
        return cast("list[object]", raw)
    return [raw]

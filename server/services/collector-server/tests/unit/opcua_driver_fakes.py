"""OPC UA 驱动测试共用的客户端与订阅假件。"""

import asyncio
from collections.abc import Callable
from types import SimpleNamespace

from asyncua import ua
from asyncua.ua.ua_binary import nodeid_to_binary

from collector_server.apps.collect.drivers.base import (
    DriverConnection,
    DriverTimeouts,
    PointSpec,
)
from collector_server.apps.collect.drivers.opcua import driver as opcua_driver
from collector_server.apps.collect.drivers.opcua.driver import OpcuaDriver
from collector_server.clock import Clock

NOW_MS = 1_767_323_045_000  # 测试固定毫秒时间戳
MAX_NODES = opcua_driver.MAX_NODES_PER_READ  # 单次读取节点数上限


def make_readings(codes: list[str]) -> dict[str, ua.DataValue]:
    """构造每个点位数值互不相同的读数映射。

    Args: codes。
    """
    return {
        f"ns=2;s={code}": ua.DataValue(
            Value=ua.Variant(float(index)),
            StatusCode_=ua.StatusCode(0),
        )
        for index, code in enumerate(codes)
    }


_OBJECT_ID_TO_VARIANT_TYPE: dict[int, ua.VariantType] = {  # 节点类型标识映射
    ua.ObjectIds.Boolean: ua.VariantType.Boolean,
    ua.ObjectIds.SByte: ua.VariantType.SByte,
    ua.ObjectIds.Byte: ua.VariantType.Byte,
    ua.ObjectIds.Int16: ua.VariantType.Int16,
    ua.ObjectIds.UInt16: ua.VariantType.UInt16,
    ua.ObjectIds.Int32: ua.VariantType.Int32,
    ua.ObjectIds.UInt32: ua.VariantType.UInt32,
    ua.ObjectIds.Int64: ua.VariantType.Int64,
    ua.ObjectIds.UInt64: ua.VariantType.UInt64,
    ua.ObjectIds.Float: ua.VariantType.Float,
    ua.ObjectIds.Double: ua.VariantType.Double,
    ua.ObjectIds.String: ua.VariantType.String,
    ua.ObjectIds.DateTime: ua.VariantType.DateTime,
    ua.ObjectIds.Guid: ua.VariantType.Guid,
    ua.ObjectIds.ByteString: ua.VariantType.ByteString,
    ua.ObjectIds.XmlElement: ua.VariantType.XmlElement,
    ua.ObjectIds.NodeId: ua.VariantType.NodeId,
    ua.ObjectIds.BaseDataType: ua.VariantType.Variant,
    ua.ObjectIds.Number: ua.VariantType.Variant,
    ua.ObjectIds.Integer: ua.VariantType.Variant,
    ua.ObjectIds.UInteger: ua.VariantType.Variant,
    ua.ObjectIds.Enumeration: ua.VariantType.Int32,
}


class FakeNode:
    """模拟 OPC UA 节点及其写入与子节点查询能力。"""

    def __init__(
        self, node_id: ua.NodeId, client: "FakeClient | None" = None
    ) -> None:
        """初始化模拟节点标识与状态容器。

        Args: node_id, client。
        """
        self.nodeid = node_id
        self._client = client
        self.written: list[object] = []
        self.children: list[ua.ReferenceDescription] = []
        self.variant_type_error: BaseException | None = None

    async def read_data_type_as_variant_type(self) -> ua.VariantType:
        """返回模拟节点声明的 OPC UA 变体类型。"""
        if self.variant_type_error is not None:
            raise self.variant_type_error
        if self._client is None:
            return ua.VariantType.Variant
        address = self.nodeid.to_string()
        if address in self._client.variant_type_errors:
            raise self._client.variant_type_errors[address]
        data_type_id = self._client.types.get(address)
        if data_type_id is None:
            return ua.VariantType.Variant
        if data_type_id not in _OBJECT_ID_TO_VARIANT_TYPE:
            raise ua.UaError(
                f"Datatype must be a subtype of builtin types {data_type_id}"
            )
        return _OBJECT_ID_TO_VARIANT_TYPE[data_type_id]

    async def write_value(self, value: object) -> None:
        """记录节点写入请求值。

        Args: value。
        """
        self.written.append(value)

    async def get_children_descriptions(self) -> list[ua.ReferenceDescription]:
        """返回预设的子节点引用描述列表。"""
        return self.children


class FakeSubscription:
    """模拟 OPC UA 订阅对象及其句柄管理与通知能力。"""

    def __init__(self) -> None:
        """初始化订阅参数、句柄及预设通知状态。"""
        self.subscription_id = 1
        self.parameters = ua.CreateSubscriptionParameters()
        self.updated: list[ua.ModifySubscriptionParameters] = []
        self.handles: list[int] = []
        self.batches: list[tuple[int, float]] = []
        self.dropped: list[int] = []
        self.dropped_batches: list[int] = []
        self.next_handle = 1
        self.notifications: dict[str, ua.DataValue] = {}
        self.rejected: dict[str, ua.StatusCode] = {}
        self.error: BaseException | None = None

    async def subscribe_data_change(
        self,
        nodes: list[FakeNode],
        *,
        queuesize: int,
        sampling_interval: ua.Duration,
    ) -> list[int | ua.StatusCode]:
        """批量注册数据变化订阅并返回句柄或拒绝状态。

        Args: nodes, queuesize, sampling_interval。
        """
        self.batches.append((len(nodes), float(sampling_interval)))
        assert queuesize == opcua_driver.QUEUE_SIZE
        if self.error is not None:
            raise self.error
        for node in nodes:
            nodeid_to_binary(node.nodeid)
        taken = list(range(self.next_handle, self.next_handle + len(nodes)))
        self.next_handle += len(nodes)
        self.handles.extend(taken)
        for node in nodes:
            reading = self.notifications.get(node.nodeid.to_string())
            if reading is not None:
                self.notify(node, reading)
        return [
            self.rejected.get(node.nodeid.to_string(), handle)
            for node, handle in zip(nodes, taken, strict=True)
        ]

    def notify(self, node: FakeNode, reading: ua.DataValue) -> None:
        """向订阅处理器派发一次数据变化通知。

        Args: node, reading。
        """
        self.handler.datachange_notification(
            node,
            reading.Value.Value if reading.Value is not None else None,
            SimpleNamespace(monitored_item=SimpleNamespace(Value=reading)),
        )

    def notify_status(self, status: ua.StatusCode) -> None:
        """向订阅处理器派发一次状态变化通知。

        Args: status。
        """
        callback = getattr(self.handler, "status_change_notification", None)
        if callback is not None:
            callback(ua.StatusChangeNotification(Status=status))

    async def unsubscribe(self, handle: list[int]) -> None:
        """取消指定监控句柄并记录批次信息。

        Args: handle。
        """
        if self.error is not None:
            raise self.error
        self.dropped_batches.append(len(handle))
        self.dropped.extend(handle)

    async def update(
        self, params: ua.ModifySubscriptionParameters
    ) -> ua.ModifySubscriptionResult:
        """更新订阅发布参数并返回修改结果。

        Args: params。
        """
        if self.error is not None:
            raise self.error
        self.updated.append(params)
        self.period = params.RequestedPublishingInterval
        self.parameters.RequestedPublishingInterval = (
            params.RequestedPublishingInterval
        )
        self.parameters.RequestedLifetimeCount = params.RequestedLifetimeCount
        self.parameters.RequestedMaxKeepAliveCount = (
            params.RequestedMaxKeepAliveCount
        )
        return ua.ModifySubscriptionResult(
            RevisedPublishingInterval=params.RequestedPublishingInterval,
            RevisedLifetimeCount=params.RequestedLifetimeCount,
            RevisedMaxKeepAliveCount=params.RequestedMaxKeepAliveCount,
        )


class FakeShortcuts:
    """模拟客户端根节点快捷入口集合。"""

    def __init__(self, objects: FakeNode) -> None:
        """初始化对象根节点引用。

        Args: objects。
        """
        self.objects = objects


class FakeClient:
    """模拟驱动测试所需的 OPC UA 客户端接口。"""

    def __init__(self, connection: DriverConnection) -> None:
        """初始化模拟客户端状态与预设数据映射。

        Args: connection。
        """
        self.connection = connection
        self.uaclient = self
        self.continuations: dict[
            bytes, tuple[list[ua.ReferenceDescription], int]
        ] = {}
        self.released: list[bytes] = []
        self.next_continuation = 0
        self.browse_requests = 0
        self.is_page_limit_ignored = False
        self.is_connected = False
        self.is_checked = False
        self.is_connect_hung = False
        self.is_disconnect_hung = False
        self.is_disconnect_requested = False
        self.is_socket_closed = False
        self.protocol = SimpleNamespace(authentication_token=ua.NodeId())
        self.nodes = FakeShortcuts(FakeNode(ua.NodeId(85)))
        self.subscription = FakeSubscription()
        self.values: dict[str, ua.DataValue] = {}
        self.built: dict[str, FakeNode] = {}
        self.types: dict[str, int] = {}
        self.type_error: Exception | None = None
        self.variant_type_errors: dict[str, BaseException] = {}
        self.asked: list[tuple[int, list[str]]] = []
        self.max_nodes_per_read: int | None = None
        self.read_errors: dict[str, BaseException] = {}
        self.read_responses: dict[str, list[ua.DataValue]] = {}
        self.on_read: Callable[[], None] | None = None

    async def browse(
        self, parameters: ua.BrowseParameters
    ) -> list[ua.BrowseResult]:
        """浏览指定节点并返回分页引用结果。

        Args: parameters。
        """
        self.browse_requests += 1
        assert parameters.View.Timestamp == ua.get_win_epoch()
        node_id = parameters.NodesToBrowse[0].NodeId
        node = (
            self.nodes.objects
            if node_id.Identifier == 85
            else self.get_node(node_id)
        )
        if self.is_page_limit_ignored:
            return [ua.BrowseResult(References=node.children)]
        return self._page(
            node.children, parameters.RequestedMaxReferencesPerNode
        )

    def _page(
        self, references: list[ua.ReferenceDescription], limit: int
    ) -> list[ua.BrowseResult]:
        """按页大小切片引用列表并生成续传游标。

        Args: references, limit。
        """
        token = None
        if len(references) > limit:
            token = str(self.next_continuation).encode()
            self.next_continuation += 1
            self.continuations[token] = (references[limit:], limit)
        return [
            ua.BrowseResult(
                References=references[:limit], ContinuationPoint_=token
            )
        ]

    async def browse_next(
        self, parameters: ua.BrowseNextParameters
    ) -> list[ua.BrowseResult]:
        """继续浏览分页结果或释放指定续传游标。

        Args: parameters。
        """
        if parameters.ReleaseContinuationPoints:
            for point in parameters.ContinuationPoints:
                self.continuations.pop(point, None)
                self.released.append(point)
            return []
        token = parameters.ContinuationPoints[0]
        references, limit = self.continuations.pop(token, ([], 200))
        return self._page(references, limit)

    async def connect(self) -> None:
        """模拟建连，支持按开关保持挂起状态。"""
        if self.is_connect_hung:
            await asyncio.Event().wait()
        self.is_connected = True

    async def disconnect(self) -> None:
        """模拟断开连接并关闭底层套接字。"""
        self.is_disconnect_requested = True
        try:
            if self.is_disconnect_hung:
                await asyncio.Event().wait()
            self.is_connected = False
        finally:
            self.disconnect_socket()

    def disconnect_socket(self) -> None:
        """标记底层套接字已关闭。"""
        self.is_socket_closed = True

    async def check_connection(self) -> None:
        """记录已执行连接活性检查。"""
        self.is_checked = True

    def get_node(self, node_id: ua.NodeId) -> FakeNode:
        """按节点标识获取或创建模拟节点。

        Args: node_id。
        """
        return self.built.setdefault(
            node_id.to_string(), FakeNode(node_id, self)
        )

    async def read_attributes(
        self,
        nodes: list[FakeNode],
        attribute: ua.AttributeIds = ua.AttributeIds.Value,
    ) -> list[ua.DataValue]:
        """批量读取模拟节点的值或数据类型属性。

        Args: nodes, attribute。
        """
        addresses = [node.nodeid.to_string() for node in nodes]
        self.asked.append((int(attribute), addresses))
        if addresses and addresses[0] in self.read_errors:
            raise self.read_errors[addresses[0]]
        if (
            self.max_nodes_per_read is not None
            and len(nodes) > self.max_nodes_per_read
        ):
            raise ua.UaStatusCodeError(ua.StatusCodes.BadTooManyOperations)
        if attribute != ua.AttributeIds.DataType:
            if self.on_read is not None:
                self.on_read()
            if addresses and addresses[0] in self.read_responses:
                return self.read_responses[addresses[0]]
            return [self._value_of(address) for address in addresses]
        if self.type_error is not None:
            raise self.type_error
        return [self._type_of(address) for address in addresses]

    def _value_of(self, address: str) -> ua.DataValue:
        """读取指定地址的预设值或返回坏质量值。

        Args: address。
        """
        found = self.values.get(address)
        if found is None:
            return ua.DataValue(StatusCode_=ua.StatusCode(0x80000000))
        return found

    def _type_of(self, address: str) -> ua.DataValue:
        """读取指定地址的预设数据类型或返回坏质量值。

        Args: address。
        """
        found = self.types.get(address)
        if found is None:
            return ua.DataValue(StatusCode_=ua.StatusCode(0x80000000))
        return ua.DataValue(
            Value=ua.Variant(ua.NodeId(found), ua.VariantType.NodeId),
            StatusCode_=ua.StatusCode(0),
        )

    async def create_subscription(
        self, period: ua.Duration, handler: object
    ) -> FakeSubscription:
        """创建并绑定处理器的模拟订阅对象。

        Args: period, handler。
        """
        self.subscription.period = period
        self.subscription.handler = handler
        return self.subscription

    def get_keepalive_count(self, period_ms: float) -> int:
        """按发布周期估算模拟保活计数。

        Args: period_ms。
        """
        effective_ms = period_ms or 1000
        return int((3_600_000 / effective_ms) * 0.75)


def make_spec(code: str, interval_ms: int = 1000) -> PointSpec:
    """构造测试用 OPC UA 点位定义。

    Args: code, interval_ms。
    """
    return PointSpec(
        point_code=code,
        address=f"ns=2;s={code}",
        sampling_interval_ms=interval_ms,
    )


def grant_server_session(client: FakeClient) -> None:
    """让假客户端处于「服务端已发会话令牌」。Args: client。"""
    client.protocol.authentication_token = ua.NodeId(1000)


def make_driver(
    *,
    clock: Clock = lambda: NOW_MS,
    request_s: float = 3.0,
    connect_s: float = 5.0,
    is_connect_hung: bool = False,
    prepare: Callable[[FakeClient], None] = lambda _client: None,
) -> tuple[OpcuaDriver, list[FakeClient]]:
    """构造注入假客户端工厂的 OPC UA 驱动及实例记录。

    Args: clock, request_s, connect_s, is_connect_hung, prepare。
    """
    built: list[FakeClient] = []

    def factory(connection: DriverConnection) -> FakeClient:
        """创建并配置单个模拟客户端实例。

        Args: connection。
        """
        client = FakeClient(connection)
        client.is_connect_hung = is_connect_hung
        prepare(client)
        built.append(client)
        return client

    made = OpcuaDriver(
        connection=DriverConnection(
            endpoint="opc.tcp://127.0.0.1:4840/x",
            timeouts=DriverTimeouts(request_s=request_s, connect_s=connect_s),
        ),
        client_factory=factory,
        clock=clock,
    )
    return made, built


def make_child(name: str, *, is_variable: bool) -> ua.ReferenceDescription:
    """构造浏览结果中的子节点引用描述项。

    Args: name, is_variable。
    """
    return ua.ReferenceDescription(
        NodeId=ua.ExpandedNodeId(Identifier=name, NamespaceIndex=2),
        BrowseName=ua.QualifiedName(name, 2),
        NodeClass_=(
            ua.NodeClass.Variable if is_variable else ua.NodeClass.Object
        ),
    )

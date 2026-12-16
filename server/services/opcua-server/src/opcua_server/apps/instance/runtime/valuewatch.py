"""地址空间的值变化监听：内部订阅一条，覆盖两条写入路径。

管理面的写值与上位机经 opc.tcp 的反向写值，最终都落到同一棵地址空间上。
在服务器**自己**身上开一条内部订阅，两条路径就都被同一个回调看见——不必在
每处写入点各挂一次钩子，也就不会漏掉将来新增的写入路径。

⚠ 用的是 asyncua 文档化的公开 API（`create_subscription` 与
`subscribe_data_change`），不是会话追踪那种子类注入的私有扩展点，
所以不受 `==1.1.8` 那条钉死的约束。
"""

import asyncio
import contextvars
import math
import uuid
from collections.abc import Awaitable, Callable
from typing import Any, TypeGuard, cast

from asyncua import ua

from lib.logging import (
    bind_log_context,
    get_logger,
    new_span_id,
    new_trace_id,
)
from opcua_server.apps.instance.errors import NodeValueRejected

_logger = get_logger("opcua.valuewatch")

# 内部订阅的发布周期。⚠ 真正的节流在 ValuePublisher 的合并窗口里，这里只要
# 足够密、别把变化压掉：设得比合并窗口大，一个窗口内就可能一次变化都收不到。
WATCH_PERIOD_MS = 100

# 值变化回调：(实例 id, 节点标识, 新值)
type OnValueChange = Callable[[uuid.UUID, str, object], Awaitable[None]]


class ValueWatcher:
    """一台实例的值变化监听。"""

    def __init__(
        self, *, instance_id: uuid.UUID, on_change: OnValueChange
    ) -> None:
        self._instance_id = instance_id
        self._on_change = on_change
        # asyncua 的 NodeId → 我们的节点标识。回调只给 Node，得自己映回去
        self._identifiers: dict[str, str] = {}
        # 我们的节点标识 → asyncua 的 NodeId 与监视项句柄，供退订与清理
        self._node_ids: dict[str, str] = {}
        self._handles: dict[str, int] = {}
        self._subscription: Any = None
        # 串行化建订、增删监视项与撤订，避免并发热改错序
        self._lock = asyncio.Lock()
        # 在途的回调任务。⚠ asyncio 只持弱引用，要自己持住直到完成
        self._running: set[asyncio.Future[None]] = set()

    async def watch(self, server: Any, nodes: dict[str, Any]) -> None:
        """建立内部订阅并订阅这批节点的值变化。

        ⚠ 初始无节点也要先建好订阅：运行中热加节点直接向该订阅补项。
        ⚠ 失败只记日志不抛：监听不上意味着「没有实时推送」，而实例本身照常
        对上位机服务。把它做成硬失败会让一条**可选**链路决定实例能不能起。

        Args: server, nodes。
        """
        async with self._lock:
            self._clear_mappings()
            subscription: Any = None
            try:
                # ⚠ server 在这一层是 Any：asyncua 的 create_subscription 与
                # subscribe_data_change 形参无标注，收敛就收在这个边界上
                subscription = await server.create_subscription(
                    WATCH_PERIOD_MS, self
                )
                self._subscription = subscription
                if nodes:
                    entries = self._register_entries(nodes)
                    result = await subscription.subscribe_data_change(
                        [node for _identifier, _node_id, node in entries]
                    )
                    self._record_handles(entries, result)
            except Exception as error:
                _logger.error(
                    "value_watch_failed",
                    "值变化监听未建立，该实例不会有实时推送",
                    instance_id=str(self._instance_id),
                    error_type=type(error).__name__,
                )
                self._subscription = None
                self._clear_mappings()
                if subscription is not None:
                    await self._delete_subscription(subscription)

    async def add(self, identifier: str, node: Any) -> None:
        """把运行中新加的节点补进订阅。

        ⚠ 不补的话，热加的节点**永远不会推值**：订阅集是在实例启动那一刻定
        下来的。而热加是文档化的能力（CONTEXT.md §6 的热生效档），表现会是
        「新加的点在页面上永远不动」，且没有任何报错。

        Args: identifier, node。
        """
        async with self._lock:
            subscription = self._subscription
            if subscription is None:
                return
            entries = self._register_entries({identifier: node})
            try:
                result = await subscription.subscribe_data_change([node])
            except Exception as error:
                self._forget_mapping(identifier, entries[0][1])
                _logger.error(
                    "value_watch_add_failed",
                    "新节点未能加入值监听，它不会推值",
                    identifier=identifier,
                    error_type=type(error).__name__,
                )
                return
            self._record_handles(entries, result)

    async def remove(self, *identifiers: str) -> None:
        """退订已移除的节点并清理内部映射。

        Args: identifiers。
        """
        if not identifiers:
            return
        async with self._lock:
            handles: list[int] = []
            for identifier in identifiers:
                node_id = self._node_ids.pop(identifier, None)
                if (
                    node_id is not None
                    and self._identifiers.get(node_id) == identifier
                ):
                    del self._identifiers[node_id]
                handle = self._handles.pop(identifier, None)
                if handle is not None:
                    handles.append(handle)
            subscription = self._subscription
            if subscription is None or not handles:
                return
            try:
                await subscription.unsubscribe(handles)
            except Exception as error:
                _logger.warning(
                    "value_watch_remove_failed",
                    "退订节点值监听失败，内部映射已清理",
                    instance_id=str(self._instance_id),
                    identifiers=list(identifiers),
                    error_type=type(error).__name__,
                )

    async def stop(self) -> None:
        """撤订阅。已经没有就什么都不做。"""
        async with self._lock:
            subscription = self._subscription
            self._subscription = None
            self._clear_mappings()
            if subscription is None:
                return
            await self._delete_subscription(subscription)

    def datachange_notification(
        self, node: Any, value: object, _data: object
    ) -> None:
        """asyncua 的回调。

        ⚠ 它是**同步**的：不能在这里 await。把活儿交给 ValuePublisher 的
        `record`，而 record 需要 await——所以这里派一个任务出去。
        ⚠ 任务句柄存进集合再在完成时移除：不存的话它可能在运行中被 GC 掉，
        表现是「有些值变化没推出去」且没有任何报错。
        ⚠ 每次通知另开一条链路：回调跑在内部订阅的循环里，那个循环抄的是
        起实例那次请求的上下文；写值那一刻的链路从这里根本够不着。

        Args: node, value, _data。
        """
        identifier = self._identifiers.get(str(node.nodeid.to_string()))
        if identifier is None:
            return
        try:
            unwrapped = _unwrap(value)
        except NodeValueRejected:
            _logger.warning(
                "value_watch_nonfinite_dropped",
                "忽略非有限浮点值变化，避免污染实时值投影",
                instance_id=str(self._instance_id),
                identifier=identifier,
            )
            return
        context = contextvars.copy_context()
        context.run(
            bind_log_context, trace_id=new_trace_id(), span_id=new_span_id()
        )
        task = asyncio.get_running_loop().create_task(
            self._deliver(identifier, unwrapped), context=context
        )
        self._running.add(task)
        task.add_done_callback(self._running.discard)

    async def _deliver(self, identifier: str, value: object) -> None:
        """把一次值变化交给回调。

        Args: identifier, value。
        """
        await self._on_change(self._instance_id, identifier, value)

    def _register_entries(
        self, nodes: dict[str, Any]
    ) -> list[tuple[str, str, Any]]:
        entries: list[tuple[str, str, Any]] = []
        for identifier, node in nodes.items():
            node_id = str(node.nodeid.to_string())
            self._identifiers[node_id] = identifier
            self._node_ids[identifier] = node_id
            entries.append((identifier, node_id, node))
        return entries

    def _record_handles(
        self, entries: list[tuple[str, str, Any]], result: object
    ) -> None:
        if not isinstance(result, list):
            return
        items = cast("list[object]", result)
        if len(items) != len(entries):
            return
        for (identifier, node_id, _node), item in zip(
            entries, items, strict=True
        ):
            if _is_handle(item):
                self._handles[identifier] = item
                continue
            self._forget_mapping(identifier, node_id)
            _logger.error(
                "value_watch_node_failed",
                "节点未能加入值监听，它不会推值",
                instance_id=str(self._instance_id),
                identifier=identifier,
                status=str(item),
            )

    def _forget_mapping(self, identifier: str, node_id: str) -> None:
        if self._identifiers.get(node_id) == identifier:
            del self._identifiers[node_id]
        if self._node_ids.get(identifier) == node_id:
            del self._node_ids[identifier]
        self._handles.pop(identifier, None)

    def _clear_mappings(self) -> None:
        self._identifiers.clear()
        self._node_ids.clear()
        self._handles.clear()

    async def _delete_subscription(self, subscription: Any) -> None:
        try:
            await subscription.delete()
        except Exception as error:
            # 实例正在停，订阅随服务器一起消失；这里失败无所谓
            _logger.warning(
                "value_watch_stop_failed",
                "撤销值监听失败，随实例停止一并释放",
                error_type=type(error).__name__,
            )


def _is_handle(value: object) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool)


def _unwrap(value: object) -> object:
    """把 asyncua 的包装值剥成可进 JSON 的裸值。

    ⚠ bytes 要转文本：推送走 JSON，一个 byte_string 节点的 bytes 会让整批
    序列化抛错。编码与 `datatypes._coerce_bytes` 的 UTF-8 约定对称。
    ⚠ 非有限浮点直接拒绝：NaN/Inf 不能进严格 JSON，也不能污染实时值投影。

    Args: value。
    """
    if isinstance(value, ua.DataValue | ua.Variant):
        return _unwrap(value.Value)
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, float) and not math.isfinite(value):
        raise NodeValueRejected("节点值只接受有限数值")
    if isinstance(value, list):
        return [_unwrap(item) for item in cast("list[object]", value)]
    if isinstance(value, tuple):
        return tuple(
            _unwrap(item) for item in cast("tuple[object, ...]", value)
        )
    return value

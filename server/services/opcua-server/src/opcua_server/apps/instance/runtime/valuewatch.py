"""提供实例地址空间节点值变化的监听与异步分发能力。"""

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
    reset_log_context,
)
from opcua_server.apps.instance.errors import NodeValueRejected

_logger = get_logger("opcua.valuewatch")

WATCH_PERIOD_MS = 100  # 值监听发布周期（毫秒）

# 值变化回调：(实例 id, 节点标识, 新值)
type OnValueChange = Callable[[uuid.UUID, str, object], Awaitable[None] | None]


class ValueWatcher:
    """监听单个实例地址空间中的节点值变化并触发回调。"""

    def __init__(
        self, *, instance_id: uuid.UUID, on_change: OnValueChange
    ) -> None:
        """初始化实例值变化监听器。Args: instance_id, on_change。"""
        self._instance_id = instance_id
        self._on_change = on_change
        self._identifiers: dict[str, str] = {}
        self._node_ids: dict[str, str] = {}
        self._handles: dict[str, int] = {}
        self._subscription: Any = None
        self._lock = asyncio.Lock()
        self._running: set[asyncio.Future[None]] = set()

    async def watch(self, server: Any, nodes: dict[str, Any]) -> None:
        """建立值变化监听并订阅初始节点集合。Args: server, nodes。"""
        async with self._lock:
            self._clear_mappings()
            subscription: Any = None
            try:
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
        """将新节点加入值变化监听。Args: identifier, node。"""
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
        """取消指定节点的值变化监听并清理状态。Args: identifiers。"""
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
        """停止并销毁当前值变化监听，未建立时无操作。"""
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
        """接收节点值变化通知并异步分发给回调。Args: node, value, _data。"""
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
        token = bind_log_context(trace_id=new_trace_id(), span_id=new_span_id())
        try:
            pending = self._on_change(self._instance_id, identifier, unwrapped)
            if pending is not None:
                context = contextvars.copy_context()
                task = asyncio.get_running_loop().create_task(
                    self._deliver(pending), context=context
                )
                self._running.add(task)
                task.add_done_callback(self._running.discard)
        finally:
            reset_log_context(token)

    async def _deliver(self, pending: Awaitable[None]) -> None:
        """等待异步值变化回调完成。Args: pending。"""
        await pending

    def _register_entries(
        self, nodes: dict[str, Any]
    ) -> list[tuple[str, str, Any]]:
        """登记待订阅节点与节点标识的映射关系。Args: nodes。"""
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
        """记录订阅成功返回的节点监听句柄并清理失败项。

        Args: entries, result。
        """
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
        """移除指定节点的监听映射与句柄记录。Args: identifier, node_id。"""
        if self._identifiers.get(node_id) == identifier:
            del self._identifiers[node_id]
        if self._node_ids.get(identifier) == node_id:
            del self._node_ids[identifier]
        self._handles.pop(identifier, None)

    def _clear_mappings(self) -> None:
        """清空全部节点映射与监听句柄记录。"""
        self._identifiers.clear()
        self._node_ids.clear()
        self._handles.clear()

    async def _delete_subscription(self, subscription: Any) -> None:
        """销毁监听对象并在失败时记录告警。Args: subscription。"""
        try:
            await subscription.delete()
        except Exception as error:
            _logger.warning(
                "value_watch_stop_failed",
                "撤销值监听失败，随实例停止一并释放",
                error_type=type(error).__name__,
            )


def _is_handle(value: object) -> TypeGuard[int]:
    """判断返回值是否为有效的监听句柄。Args: value。"""
    return isinstance(value, int) and not isinstance(value, bool)


def _unwrap(value: object) -> object:
    """将协议包装值转换为可序列化的基础值并拒绝非有限浮点。Args: value。"""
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

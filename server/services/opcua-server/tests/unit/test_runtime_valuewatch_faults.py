"""验证值监听器在订阅失败、热增删、重启与异常值输入时的降级及清理契约。"""

import asyncio
import contextvars
import uuid

import pytest
from asyncua import ua

from lib.logging.context import (
    bind_log_context,
    current_log_context,
    reset_log_context,
)
from opcua_server.apps.instance.errors import NodeValueRejected
from opcua_server.apps.instance.runtime.valuewatch import (
    ValueWatcher,
    _unwrap,
)

INSTANCE = uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6")  # 测试实例 ID


async def _noop(
    _instance_id: uuid.UUID, _identifier: str, _value: object
) -> None:
    """空变更回调占位函数。Args: _instance_id, _identifier, _value。"""
    return None  # noqa: RET501


def _watcher() -> ValueWatcher:
    """构造绑定空回调的值监听器测试实例。"""
    return ValueWatcher(instance_id=INSTANCE, on_change=_noop)


class _NodeId:
    """提供字符串表示的节点 ID 测试替身。"""

    def __init__(self, text: str) -> None:
        """初始化节点 ID 文本。Args: text。"""
        self._text = text

    def to_string(self) -> str:
        """返回节点 ID 字符串表示。"""
        return self._text


class _Node:
    """携带节点 ID 的节点测试替身。"""

    def __init__(self, text: str) -> None:
        """初始化节点对象。Args: text。"""
        self.nodeid = _NodeId(text)


class _Subscription:
    """支持按需注入失败结果的订阅测试替身。"""

    def __init__(
        self,
        *,
        refuse_from_call: int | None = None,
        should_refuse_delete: bool = False,
        should_refuse_unsubscribe: bool = False,
        subscribe_results: list[object] | None = None,
    ) -> None:
        """初始化订阅替身及故障注入开关。

        Args: refuse_from_call, should_refuse_delete,
        should_refuse_unsubscribe, subscribe_results。
        """
        self.calls = 0
        self.subscribed: list[object] = []
        self.unsubscribed: list[list[int]] = []
        self.is_deleted = False
        self._next_handle = 100
        self._refuse_from_call = refuse_from_call
        self._should_refuse_delete = should_refuse_delete
        self._should_refuse_unsubscribe = should_refuse_unsubscribe
        self._subscribe_results = subscribe_results

    async def subscribe_data_change(self, nodes: list[object]) -> list[object]:
        """记录订阅节点并返回句柄或预设结果。Args: nodes。"""
        self.calls += 1
        refuse_from = self._refuse_from_call
        if refuse_from is not None and self.calls >= refuse_from:
            raise RuntimeError("subscribe refused")
        self.subscribed.extend(nodes)
        if self._subscribe_results is not None:
            return list(self._subscribe_results)
        handles: list[object] = []
        for _node in nodes:
            self._next_handle += 1
            handles.append(self._next_handle)
        return handles

    async def unsubscribe(self, handles: list[int]) -> None:
        """记录取消订阅句柄或按配置抛错。Args: handles。"""
        if self._should_refuse_unsubscribe:
            raise RuntimeError("unsubscribe refused")
        self.unsubscribed.append(list(handles))

    async def delete(self) -> None:
        """标记订阅已删除或按配置抛错。"""
        if self._should_refuse_delete:
            raise RuntimeError("delete refused")
        self.is_deleted = True


class _Server:
    """支持模拟订阅创建失败的服务测试替身。"""

    def __init__(self, subscription: object | None) -> None:
        """初始化服务替身及其预设订阅。Args: subscription。"""
        self._subscription = subscription
        self.attempts = 0

    async def create_subscription(
        self, _period_ms: int, _handler: object
    ) -> object:
        """返回预设订阅或模拟创建失败。Args: _period_ms, _handler。"""
        self.attempts += 1
        if self._subscription is None:
            raise RuntimeError("no subscription for you")
        return self._subscription


async def test_a_refused_subscription_degrades_instead_of_raising() -> None:
    """验证创建订阅被拒时监听器降级且不重复重试。"""
    server = _Server(None)
    watcher = _watcher()
    await watcher.watch(server, {"t": _Node("ns=2;s=t")})
    await watcher.add("p", _Node("ns=2;s=p"))
    await watcher.stop()
    assert server.attempts == 1


async def test_a_failed_hot_add_is_logged_not_raised() -> None:
    """验证热添加节点订阅失败时不抛出异常且不影响停止清理。"""
    subscription = _Subscription(refuse_from_call=2)
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {"t": _Node("ns=2;s=t")})
    await watcher.add("p", _Node("ns=2;s=p"))
    await watcher.stop()
    assert subscription.is_deleted is True


async def test_a_failed_unsubscribe_on_stop_is_tolerated() -> None:
    """验证停止时删除订阅失败不会向外抛出异常。"""
    subscription = _Subscription(should_refuse_delete=True)
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {"t": _Node("ns=2;s=t")})
    await watcher.stop()
    assert subscription.is_deleted is False


async def test_a_change_on_an_unknown_node_is_ignored() -> None:
    """验证未知节点的变更通知被忽略而不触发回调。"""
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
        """记录收到变更通知的节点标识。

        Args: _instance_id, identifier, _value。
        """
        seen.append(identifier)

    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    watcher.datachange_notification(_Node("ns=2;s=ghost"), 1.0, None)
    await asyncio.sleep(0)
    assert seen == []


def test_unwrap_peels_datavalue_and_variant() -> None:
    """验证解包操作提取 DataValue 与 Variant 内的原始值。"""
    wrapped = ua.DataValue(Value=ua.Variant(5.5))
    assert _unwrap(wrapped) == 5.5


def test_unwrap_turns_bytes_into_text() -> None:
    """验证解包操作将字节值解码为文本。"""
    assert _unwrap(b"abc") == "abc"
    assert _unwrap(ua.Variant("字节".encode())) == "字节"
    assert _unwrap(ua.DataValue(Value=ua.Variant(b""))) == ""


def test_unwrap_replaces_bytes_that_are_not_utf8() -> None:
    """验证解包操作将非 UTF-8 字节替换为占位符。"""
    assert _unwrap(b"\xff") == "\ufffd"


def test_unwrap_reaches_into_array_values() -> None:
    """验证解包操作递归处理数组与元组中的字节元素。"""
    assert _unwrap(ua.Variant([b"a", b"b"])) == ["a", "b"]
    assert _unwrap([1.5, 2.5]) == [1.5, 2.5]
    assert _unwrap((1.5, b"a")) == (1.5, "a")


async def test_a_pending_callback_is_held_until_it_finishes() -> None:
    """验证在途回调任务在停止期间保持引用直至执行完成。"""
    release = asyncio.Event()
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
        """等待放行信号后记录节点标识。

        Args: _instance_id, identifier, _value。
        """
        await release.wait()
        seen.append(identifier)

    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    await watcher.watch(
        _Server(_Subscription()), {"temp": _Node("ns=2;s=temp")}
    )
    watcher.datachange_notification(_Node("ns=2;s=temp"), 1.0, None)
    await watcher.stop()
    assert len(watcher._running) == 1

    release.set()
    await asyncio.gather(*watcher._running)
    await asyncio.sleep(0)
    assert seen == ["temp"]
    assert watcher._running == set()


async def test_empty_watch_creates_subscription_for_later_hot_adds() -> None:
    """验证空节点集合启动仍创建订阅以支持后续热添加节点。"""
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录节点标识与变更值。Args: _instance_id, identifier, value。"""
        seen.append((identifier, value))

    subscription = _Subscription()
    server = _Server(subscription)
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    await watcher.watch(server, {})
    assert server.attempts == 1
    assert subscription.calls == 0

    node = _Node("ns=2;s=temp")
    await watcher.add("temp", node)
    assert subscription.subscribed == [node]

    watcher.datachange_notification(node, 12.5, None)
    await asyncio.gather(*watcher._running)
    assert seen == [("temp", 12.5)]
    await watcher.stop()
    assert subscription.is_deleted is True


async def test_empty_watch_refused_subscription_degrades_without_retrying() -> (
    None
):
    """验证空监听时订阅被拒会降级且后续热加不重试。"""
    server = _Server(None)
    watcher = _watcher()
    await watcher.watch(server, {})
    await watcher.add("temp", _Node("ns=2;s=temp"))
    await watcher.stop()
    assert server.attempts == 1


async def test_restart_cycle_clears_stale_mappings_and_watches_new_nodes() -> (
    None
):
    """验证停止后重启会清除旧节点映射并正常监听新节点。"""
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录节点标识与变更值。Args: _instance_id, identifier, value。"""
        seen.append((identifier, value))

    first_sub = _Subscription()
    second_sub = _Subscription()
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    first_node = _Node("ns=2;s=first")
    await watcher.watch(_Server(first_sub), {"first": first_node})
    await watcher.stop()

    watcher.datachange_notification(first_node, 1.0, None)
    await asyncio.sleep(0)
    assert seen == []

    second_node = _Node("ns=2;s=second")
    await watcher.watch(_Server(second_sub), {})
    await watcher.add("second", second_node)
    watcher.datachange_notification(second_node, 2.0, None)
    await asyncio.gather(*watcher._running)
    assert seen == [("second", 2.0)]
    await watcher.stop()


async def test_remove_unsubscribes_handles_and_ignores_later_changes() -> None:
    """验证移除节点会取消对应句柄订阅并忽略后续变更。"""
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录节点标识与变更值。Args: _instance_id, identifier, value。"""
        seen.append((identifier, value))

    subscription = _Subscription()
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    first = _Node("ns=2;s=first")
    second = _Node("ns=2;s=second")
    third = _Node("ns=2;s=third")
    await watcher.watch(
        _Server(subscription), {"first": first, "second": second}
    )
    await watcher.add("third", third)

    await watcher.remove("first", "third", "unknown")
    assert subscription.unsubscribed == [[101, 103]]

    watcher.datachange_notification(first, 1.0, None)
    watcher.datachange_notification(third, 3.0, None)
    watcher.datachange_notification(second, 2.0, None)
    await asyncio.gather(*watcher._running)
    assert seen == [("second", 2.0)]
    await watcher.stop()


async def test_a_failed_unsubscribe_on_remove_still_clears_mappings() -> None:
    """验证移除节点时取消订阅失败仍会清除本地节点映射。"""
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
        """记录节点标识。Args: _instance_id, identifier, _value。"""
        seen.append(identifier)

    subscription = _Subscription(should_refuse_unsubscribe=True)
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    node = _Node("ns=2;s=temp")
    await watcher.watch(_Server(subscription), {"temp": node})
    await watcher.remove("temp")
    watcher.datachange_notification(node, 1.0, None)
    await asyncio.sleep(0)
    assert seen == []
    await watcher.stop()


async def test_failed_hot_add_does_not_leave_stale_mapping() -> None:
    """验证热添加节点失败后不会保留失效节点映射。"""
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
        """记录节点标识。Args: _instance_id, identifier, _value。"""
        seen.append(identifier)

    subscription = _Subscription(refuse_from_call=2)
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    await watcher.watch(_Server(subscription), {"temp": _Node("ns=2;s=temp")})
    rejected = _Node("ns=2;s=pressure")
    await watcher.add("pressure", rejected)
    watcher.datachange_notification(rejected, 2.0, None)
    await asyncio.sleep(0)
    assert seen == []
    await watcher.stop()


async def test_bad_status_from_subscribe_drops_failed_node_mapping() -> None:
    """验证订阅结果含错误状态码时丢弃失败节点并保留成功节点。"""
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录节点标识与变更值。Args: _instance_id, identifier, value。"""
        seen.append((identifier, value))

    bad_status = ua.StatusCode(ua.StatusCodes.BadAttributeIdInvalid)
    subscription = _Subscription(subscribe_results=[201, bad_status])
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    good_node = _Node("ns=2;s=good")
    bad_node = _Node("ns=2;s=bad")
    await watcher.watch(
        _Server(subscription), {"good": good_node, "bad": bad_node}
    )
    watcher.datachange_notification(bad_node, 9.0, None)
    watcher.datachange_notification(good_node, 4.0, None)
    await asyncio.gather(*watcher._running)
    assert seen == [("good", 4.0)]
    await watcher.remove("good", "bad")
    assert subscription.unsubscribed == [[201]]
    await watcher.stop()


@pytest.mark.parametrize(
    "value",
    [
        float("nan"),
        float("inf"),
        float("-inf"),
        ua.Variant(float("nan"), ua.VariantType.Double),
        ua.DataValue(Value=ua.Variant(float("inf"), ua.VariantType.Float)),
        [1.0, float("nan")],
        ua.Variant([1.0, float("-inf")]),
        [[2.0, float("inf")]],
        (1.0, float("nan")),
    ],
    ids=[
        "nan",
        "+inf",
        "-inf",
        "variant-nan",
        "datavalue-inf",
        "list-nan",
        "variant-list-neg-inf",
        "nested-list-inf",
        "tuple-nan",
    ],
)
def test_unwrap_rejects_nonfinite_floats(value: object) -> None:
    """验证解包操作拒绝任意嵌套层级的非有限浮点数。Args: value。"""
    with pytest.raises(NodeValueRejected):
        _unwrap(value)


async def test_datachange_drops_nonfinite_floats_without_polluting() -> None:
    """验证非有限浮点变更被丢弃且不影响后续正常值推送。"""
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """记录节点标识与变更值。Args: _instance_id, identifier, value。"""
        seen.append((identifier, value))

    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    node = _Node("ns=2;s=temp")
    await watcher.watch(_Server(_Subscription()), {"temp": node})

    for bad_value in (
        float("nan"),
        float("inf"),
        float("-inf"),
        [1.5, float("nan")],
    ):
        watcher.datachange_notification(node, bad_value, None)

    watcher.datachange_notification(node, 42.5, None)
    await asyncio.gather(*watcher._running)
    assert seen == [("temp", 42.5)]
    await watcher.stop()


async def test_failed_initial_subscribe_cleans_up_created_subscription() -> (
    None
):
    """验证初始订阅失败时会清理已创建的订阅对象。"""
    subscription = _Subscription(refuse_from_call=1)
    watcher = _watcher()
    node = _Node("ns=2;s=temp")
    await watcher.watch(_Server(subscription), {"temp": node})
    assert subscription.is_deleted is True
    await watcher.remove()
    await watcher.remove("temp")
    assert subscription.unsubscribed == []


async def test_remove_unknown_identifier_skips_unsubscribe_call() -> None:
    """验证移除未知节点时跳过取消订阅调用。"""
    subscription = _Subscription()
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {})
    await watcher.remove("unknown")
    assert subscription.unsubscribed == []
    await watcher.stop()


async def test_non_list_subscribe_result_keeps_mapping_without_handle() -> None:
    """验证订阅返回非列表结果时仍保留映射且移除时不调用取消订阅。"""

    class _BareSubscription:
        """返回空订阅结果的最小订阅替身。"""

        def __init__(self) -> None:
            """初始化取消订阅调用记录。"""
            self.unsubscribed: list[list[int]] = []

        async def subscribe_data_change(self, _nodes: list[object]) -> None:
            """返回 None 模拟无句柄返回。Args: _nodes。"""
            return None  # noqa: RET501

        async def unsubscribe(self, handles: list[int]) -> None:
            """记录取消订阅句柄列表。Args: handles。"""
            self.unsubscribed.append(list(handles))

        async def delete(self) -> None:
            """执行空删除操作。"""
            return None  # noqa: RET501

    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
        """记录节点标识。Args: _instance_id, identifier, _value。"""
        seen.append(identifier)

    subscription = _BareSubscription()
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    node = _Node("ns=2;s=temp")
    await watcher.watch(_Server(subscription), {"temp": node})
    watcher.datachange_notification(node, 1.0, None)
    await asyncio.gather(*watcher._running)
    assert seen == ["temp"]
    await watcher.remove("temp")
    assert subscription.unsubscribed == []
    await watcher.stop()


async def test_mismatched_subscribe_result_length_keeps_mapping() -> None:
    """验证订阅结果长度不匹配时移除操作不调用取消订阅。"""
    subscription = _Subscription(subscribe_results=[])
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {"temp": _Node("ns=2;s=temp")})
    await watcher.remove("temp")
    assert subscription.unsubscribed == []
    await watcher.stop()


async def test_sync_on_change_runs_inline_without_task_or_context_copy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证同步值变化回调在通知内直接执行且不拷贝上下文或创建任务。

    Args: monkeypatch。
    """
    seen: list[tuple[uuid.UUID, str, object, str | None]] = []

    def on_change(
        instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
        """同步记录节点变化及当前追踪标识。

        Args: instance_id, identifier, value。
        """
        seen.append(
            (instance_id, identifier, value, current_log_context().trace_id)
        )

    def fail_copy_context() -> object:
        """禁止同步回调路径复制上下文。"""
        raise AssertionError("同步回调不应调用 copy_context")

    monkeypatch.setattr(contextvars, "copy_context", fail_copy_context)
    subscription = _Subscription()
    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    node = _Node("ns=2;s=temp")
    await watcher.watch(_Server(subscription), {"temp": node})
    outer_trace = "f" * 32
    token = bind_log_context(trace_id=outer_trace, span_id="e" * 16)
    try:
        watcher.datachange_notification(node, 22.5, None)
        assert current_log_context().trace_id == outer_trace
    finally:
        reset_log_context(token)
    assert len(seen) == 1
    assert seen[0][:3] == (INSTANCE, "temp", 22.5)
    assert seen[0][3] is not None
    assert seen[0][3] != outer_trace
    assert watcher._running == set()
    await watcher.stop()

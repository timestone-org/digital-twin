"""值监听的失败处置：监听不上只降级，不许把实例拖死。

⚠ 这一层守的是「可选链路不决定实例生死」：订阅建不上、热加失败、撤订阅
失败，实例都必须照常服务，代价只是少实时推送。正路径由 integration 那组
用真实例守着，这里专门打假件注入失败。
"""

import asyncio
import uuid

import pytest
from asyncua import ua

from opcua_server.apps.instance.errors import NodeValueRejected
from opcua_server.apps.instance.runtime.valuewatch import (
    ValueWatcher,
    _unwrap,
)

INSTANCE = uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6")


async def _noop(
    _instance_id: uuid.UUID, _identifier: str, _value: object
) -> None:
    return None


def _watcher() -> ValueWatcher:
    return ValueWatcher(instance_id=INSTANCE, on_change=_noop)


class _NodeId:
    def __init__(self, text: str) -> None:
        self._text = text

    def to_string(self) -> str:
        return self._text


class _Node:
    def __init__(self, text: str) -> None:
        self.nodeid = _NodeId(text)


class _Subscription:
    """可注入失败点的假订阅。"""

    def __init__(
        self,
        *,
        refuse_from_call: int | None = None,
        should_refuse_delete: bool = False,
        should_refuse_unsubscribe: bool = False,
        subscribe_results: list[object] | None = None,
    ) -> None:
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
        if self._should_refuse_unsubscribe:
            raise RuntimeError("unsubscribe refused")
        self.unsubscribed.append(list(handles))

    async def delete(self) -> None:
        if self._should_refuse_delete:
            raise RuntimeError("delete refused")
        self.is_deleted = True


class _Server:
    """create_subscription 可失败的假服务器。"""

    def __init__(self, subscription: object | None) -> None:
        self._subscription = subscription
        self.attempts = 0

    async def create_subscription(
        self, _period_ms: int, _handler: object
    ) -> object:
        self.attempts += 1
        if self._subscription is None:
            raise RuntimeError("no subscription for you")
        return self._subscription


async def test_a_refused_subscription_degrades_instead_of_raising() -> None:
    # ⚠ 监听不上意味着「没有实时推送」，实例本身必须照常起
    server = _Server(None)
    watcher = _watcher()
    await watcher.watch(server, {"t": _Node("ns=2;s=t")})
    # 降级后热加与停止都要安静跳过——没有订阅可补、可撤，也不再重试
    await watcher.add("p", _Node("ns=2;s=p"))
    await watcher.stop()
    assert server.attempts == 1


async def test_a_failed_hot_add_is_logged_not_raised() -> None:
    # ⚠ 一个节点没挂上监听，不能把已经在推的其他节点一起拖下水
    subscription = _Subscription(refuse_from_call=2)
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {"t": _Node("ns=2;s=t")})
    await watcher.add("p", _Node("ns=2;s=p"))
    await watcher.stop()
    assert subscription.is_deleted is True


async def test_a_failed_unsubscribe_on_stop_is_tolerated() -> None:
    # ⚠ 实例正在停，订阅随服务器一起消失；这里失败不该冒泡打断关停
    subscription = _Subscription(should_refuse_delete=True)
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {"t": _Node("ns=2;s=t")})
    await watcher.stop()
    assert subscription.is_deleted is False


async def test_a_change_on_an_unknown_node_is_ignored() -> None:
    # ⚠ 停机窗口里节点表已清空，这时的回调只能安静丢弃，不能派任务
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
        seen.append(identifier)

    watcher = ValueWatcher(instance_id=INSTANCE, on_change=on_change)
    watcher.datachange_notification(_Node("ns=2;s=ghost"), 1.0, None)
    await asyncio.sleep(0)
    assert seen == []


def test_unwrap_peels_datavalue_and_variant() -> None:
    # asyncua 的通知值包着 DataValue(Variant(...))，推给页面前要剥成裸值
    wrapped = ua.DataValue(Value=ua.Variant(5.5))
    assert _unwrap(wrapped) == 5.5


def test_unwrap_turns_bytes_into_text() -> None:
    # ⚠ byte_string 节点的值是 bytes，进 JSON 信封会让整批推送抛 TypeError
    assert _unwrap(b"abc") == "abc"
    assert _unwrap(ua.Variant("字节".encode())) == "字节"
    assert _unwrap(ua.DataValue(Value=ua.Variant(b""))) == ""


def test_unwrap_replaces_bytes_that_are_not_utf8() -> None:
    assert _unwrap(b"\xff") == "\ufffd"


def test_unwrap_reaches_into_array_values() -> None:
    assert _unwrap(ua.Variant([b"a", b"b"])) == ["a", "b"]
    assert _unwrap([1.5, 2.5]) == [1.5, 2.5]
    assert _unwrap((1.5, b"a")) == (1.5, "a")


async def test_a_pending_callback_is_held_until_it_finishes() -> None:
    release = asyncio.Event()
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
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
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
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
    server = _Server(None)
    watcher = _watcher()
    await watcher.watch(server, {})
    await watcher.add("temp", _Node("ns=2;s=temp"))
    await watcher.stop()
    assert server.attempts == 1


async def test_restart_cycle_clears_stale_mappings_and_watches_new_nodes() -> (
    None
):
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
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
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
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
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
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
    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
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
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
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
    with pytest.raises(NodeValueRejected):
        _unwrap(value)


async def test_datachange_drops_nonfinite_floats_without_polluting() -> None:
    seen: list[tuple[str, object]] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, value: object
    ) -> None:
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
    subscription = _Subscription(refuse_from_call=1)
    watcher = _watcher()
    node = _Node("ns=2;s=temp")
    await watcher.watch(_Server(subscription), {"temp": node})
    assert subscription.is_deleted is True
    await watcher.remove()
    await watcher.remove("temp")
    assert subscription.unsubscribed == []


async def test_remove_unknown_identifier_skips_unsubscribe_call() -> None:
    subscription = _Subscription()
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {})
    await watcher.remove("unknown")
    assert subscription.unsubscribed == []
    await watcher.stop()


async def test_non_list_subscribe_result_keeps_mapping_without_handle() -> None:
    class _BareSubscription:
        def __init__(self) -> None:
            self.unsubscribed: list[list[int]] = []

        async def subscribe_data_change(self, _nodes: list[object]) -> None:
            return None

        async def unsubscribe(self, handles: list[int]) -> None:
            self.unsubscribed.append(list(handles))

        async def delete(self) -> None:
            return None

    seen: list[str] = []

    async def on_change(
        _instance_id: uuid.UUID, identifier: str, _value: object
    ) -> None:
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
    subscription = _Subscription(subscribe_results=[])
    watcher = _watcher()
    await watcher.watch(_Server(subscription), {"temp": _Node("ns=2;s=temp")})
    await watcher.remove("temp")
    assert subscription.unsubscribed == []
    await watcher.stop()

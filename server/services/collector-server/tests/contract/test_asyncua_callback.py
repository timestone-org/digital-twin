"""验证本驱动与 asyncua 订阅回调约定的一致性。"""

import inspect

from asyncua.common.subscription import Subscription

from collector_server.apps.collect.drivers.opcua.notifier import (
    DataChangeNotifier,
)

POSITIONAL_CALL = "datachange_notification(*args)"  # 位置参数回调语句


def test_asyncua_calls_the_value_callback_positionally() -> None:
    """验证 asyncua 以位置参数方式调用数据变更回调。"""
    assert POSITIONAL_CALL in inspect.getsource(Subscription)


def test_asyncua_awaits_the_callback_only_when_it_is_a_coroutine() -> None:
    """验证 asyncua 仅在回调为协程时执行等待。"""
    assert "iscoroutinefunction" in inspect.getsource(Subscription)


def test_the_callback_takes_node_value_and_notification() -> None:
    """验证数据变更回调参数列表符合约定。"""
    signature = inspect.signature(DataChangeNotifier.datachange_notification)
    assert list(signature.parameters) == ["self", "node", "value", "data"]

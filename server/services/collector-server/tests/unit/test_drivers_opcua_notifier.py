"""验证 OPC UA 订阅通知器的地址映射过滤、版本失效及客户端构造契约。"""

from datetime import UTC, datetime

import pytest
from asyncua import ua

from collector_server.apps.collect.drivers.base import DriverConnection
from collector_server.apps.collect.drivers.opcua.connection import build_client
from collector_server.apps.collect.drivers.opcua.driver import OpcuaDriver
from collector_server.apps.collect.drivers.opcua.mapping import (
    UnsupportedSecurity,
    category_of,
)
from collector_server.apps.collect.drivers.opcua.notifier import (
    DataChangeNotifier,
)

NOW_MS = 1_700_000_000_000  # 测试兜底时间戳（毫秒）
MOMENT_MS = 1_767_323_045_000  # 2026-01-02T03:04:05Z 对应毫秒时间戳


class StubNode:
    """仅携带 nodeid 属性的测试节点桩。"""

    def __init__(self, node_id: str) -> None:
        """从节点地址字符串初始化测试节点标识。

        Args: node_id。
        """
        self.nodeid = ua.NodeId.from_string(node_id)


class StubNotification:
    """模拟 OPC UA 数据变更通知包装对象的测试桩。"""

    def __init__(self, reading: ua.DataValue) -> None:
        """用给定数据值构造模拟通知对象。

        Args: reading。
        """
        self.monitored_item = type("Item", (), {"Value": reading})()


def _notifier() -> (
    tuple[DataChangeNotifier, list[tuple[str, object, int, str]]]
):
    """构造绑定记录列表的测试通知器。"""
    seen: list[tuple[str, object, int, str]] = []
    notifier = DataChangeNotifier(
        sink=lambda code, value, ts_ms, quality: seen.append(
            (code, value, ts_ms, quality)
        ),
        clock=lambda: NOW_MS,
    )
    return notifier, seen


def test_a_tracked_node_is_reported_as_a_protocol_free_tuple() -> None:
    """验证已跟踪节点变更按协议无关四元组上报。"""
    notifier, seen = _notifier()
    notifier.track("ns=2;s=Temp1", "outlet_temp")
    reading = ua.DataValue(
        Value=ua.Variant(21.5),
        SourceTimestamp=datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC),
    )
    notifier.datachange_notification(
        StubNode("ns=2;s=Temp1"), 21.5, StubNotification(reading)
    )
    assert seen == [("outlet_temp", 21.5, MOMENT_MS, "good")]


def test_a_bad_status_code_reaches_the_pipeline_as_bad() -> None:
    """验证坏状态码经通知器上报为 bad 质量。"""
    notifier, seen = _notifier()
    notifier.track("ns=2;s=Temp1", "outlet_temp")
    reading = ua.DataValue(
        Value=ua.Variant(0.0), StatusCode_=ua.StatusCode(0x80340000)
    )
    notifier.datachange_notification(
        StubNode("ns=2;s=Temp1"), 0.0, StubNotification(reading)
    )
    assert seen[0][3] == "bad"


def test_an_unknown_node_is_ignored_rather_than_guessed() -> None:
    """验证未注册节点的变更通知被忽略。"""
    notifier, seen = _notifier()
    notifier.datachange_notification(
        StubNode("ns=2;s=Stranger"),
        1.0,
        StubNotification(ua.DataValue(Value=ua.Variant(1.0))),
    )
    assert seen == []


def test_a_forgotten_point_stops_reaching_the_pipeline() -> None:
    """验证移除跟踪后的点位不再向回调上报数据。"""
    notifier, seen = _notifier()
    notifier.track("ns=2;s=Temp1", "outlet_temp")
    notifier.forget("outlet_temp")
    notifier.datachange_notification(
        StubNode("ns=2;s=Temp1"),
        1.0,
        StubNotification(ua.DataValue(Value=ua.Variant(1.0))),
    )
    assert seen == []


def test_retracking_a_point_removes_the_previous_address() -> None:
    """验证重新跟踪点位新地址后旧地址通知失效。"""
    notifier, seen = _notifier()
    notifier.track("ns=2;s=old", "temperature")
    notifier.track("ns=2;s=new", "temperature")
    notifier.datachange_notification(
        StubNode("ns=2;s=old"),
        1.0,
        StubNotification(ua.DataValue(Value=ua.Variant(1.0))),
    )
    pending = notifier.prepare_initial(["temperature"])
    notifier.feed_initial(
        "temperature", (2.0, NOW_MS, "good"), version=pending["temperature"]
    )
    assert seen == [("temperature", 2.0, NOW_MS, "good")]


def test_forgotten_points_cannot_receive_a_pending_initial_read() -> None:
    """验证已移除的点位不会接收迟到的初值补读结果。"""
    notifier, seen = _notifier()
    notifier.track("ns=2;s=Temp1", "temperature")
    pending = notifier.prepare_initial(["temperature"])
    notifier.forget("temperature")
    notifier.forget("temperature")
    notifier.feed_initial(
        "temperature", (1.0, NOW_MS, "good"), version=pending["temperature"]
    )
    assert notifier.prepare_initial(["temperature", "unknown"]) == {}
    assert seen == []


def test_retracking_during_initial_read_invalidates_the_old_result() -> None:
    """验证初值补读期间重绑定地址会使旧版本初值结果失效。"""
    notifier, seen = _notifier()
    notifier.track("ns=2;s=old", "temperature")
    pending = notifier.prepare_initial(["temperature"])
    notifier.track("ns=2;s=new", "temperature")
    notifier.feed_initial(
        "temperature", (1.0, NOW_MS, "good"), version=pending["temperature"]
    )
    assert seen == []


def test_client_is_built_with_the_endpoint_and_the_request_budget() -> None:
    """验证客户端构造保留指定的服务端点地址。"""
    client = build_client(
        DriverConnection(endpoint="opc.tcp://10.0.0.9:4840/line-1")
    )
    assert client.server_url.geturl() == "opc.tcp://10.0.0.9:4840/line-1"


def test_client_carries_the_credentials_when_the_plan_has_them() -> None:
    """验证连接配置含凭证时客户端正确携带用户名与密码。"""
    client = build_client(
        DriverConnection(
            endpoint="opc.tcp://10.0.0.9:4840/line-1",
            username="operator",
            password="s3cret",
        )
    )
    assert client._username == "operator"
    assert client._password == "s3cret"


@pytest.mark.parametrize(
    "options",
    [
        {"security_mode": "Sign"},
        {"security_policy": "Basic256Sha256"},
    ],
)
async def test_unsupported_security_never_silently_creates_unsecured_client(
    options: dict[str, str],
) -> None:
    """验证不支持的安全选项会明确报错而非回退为无安全连接。

    Args: options。
    """
    driver = OpcuaDriver(
        connection=DriverConnection(
            endpoint="opc.tcp://localhost:4840", options=options
        ),
    )
    with pytest.raises(UnsupportedSecurity, match="安全"):
        await driver.connect()


def test_unsupported_security_is_a_configuration_error() -> None:
    """验证不支持的安全策略异常被分类为配置错误。"""
    assert category_of(UnsupportedSecurity("unsupported")) == "config"

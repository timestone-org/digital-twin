"""验证采集计划转换为驱动连接参数、点位规格与重连判据的契约。

设计依据见 ADR-0011。
"""

from collector_server.apps.collect.drivers.base import DriverTimeouts
from collector_server.apps.collect.plan.adapt import (
    specs_of,
    to_connection,
    without_points,
)
from collectwire import CollectPlan

PAYLOAD = {  # 契约测试采集计划样本
    "version": "v7",
    "sources": [
        {
            "source_id": "0192f000-0000-7000-8000-000000000001",
            "code": "line-1",
            "protocol": "opcua",
            "endpoint": "opc.tcp://10.0.0.9:4840/line-1",
            "read_mode": "subscribe",
            "poll_interval_ms": 1000,
            "options": {"security_policy": "None"},
            "username": "operator",
            "password": "s3cret",
            "points": [
                {
                    "point_code": "outlet_temp",
                    "address": "ns=2;s=Temp1",
                    "sampling_interval_ms": 1000,
                }
            ],
        }
    ],
}


def test_a_source_translates_into_driver_inputs() -> None:
    """验证数据源计划可完整转换为驱动连接输入。"""
    source = CollectPlan.model_validate(PAYLOAD).sources[0]
    connection = to_connection(source, DriverTimeouts())
    assert connection.endpoint == "opc.tcp://10.0.0.9:4840/line-1"
    assert connection.username == "operator"
    assert connection.password == "s3cret"
    assert connection.options == {"security_policy": "None"}


def test_a_source_without_credentials_connects_anonymously() -> None:
    """验证缺少凭据的数据源转换为匿名连接输入。"""
    payload = {**PAYLOAD["sources"][0], "username": None, "password": None}  # type: ignore[index]  # 契约样本是字面量
    plan = CollectPlan.model_validate({"version": "v7", "sources": [payload]})
    connection = to_connection(plan.sources[0], DriverTimeouts())
    assert (connection.username, connection.password) == (None, None)


def test_the_addressing_string_reaches_the_driver_untouched() -> None:
    """验证点位寻址串在转换过程中原样透传给驱动。"""
    specs = specs_of(CollectPlan.model_validate(PAYLOAD).sources[0])
    assert [spec.address for spec in specs] == ["ns=2;s=Temp1"]
    assert [spec.point_code for spec in specs] == ["outlet_temp"]
    assert [spec.sampling_interval_ms for spec in specs] == [1000]


def test_the_archive_parameters_do_not_travel_to_the_driver() -> None:
    """验证归档配置字段不会传入驱动点位规格。"""
    spec = specs_of(CollectPlan.model_validate(PAYLOAD).sources[0])[0]
    assert not hasattr(spec, "archive_enabled")


def test_a_source_with_no_points_yields_no_specs() -> None:
    """验证无点位的数据源转换后得到空点位规格。"""
    payload = {**PAYLOAD["sources"][0], "points": []}  # type: ignore[index]  # 契约样本是字面量
    plan = CollectPlan.model_validate({"version": "v7", "sources": [payload]})
    assert specs_of(plan.sources[0]) == ()


def test_changing_only_points_leaves_the_connection_identity_equal() -> None:
    """验证仅变更点位列表不会改变数据源连接标识。"""
    plan = CollectPlan.model_validate(PAYLOAD)
    grown = plan.sources[0].model_copy(update={"points": ()})
    assert without_points(grown) == without_points(plan.sources[0])


def test_changing_the_endpoint_does_change_the_connection_identity() -> None:
    """验证变更端点地址会改变数据源连接标识。"""
    plan = CollectPlan.model_validate(PAYLOAD)
    moved = plan.sources[0].model_copy(update={"endpoint": "opc.tcp://other"})
    assert without_points(moved) != without_points(plan.sources[0])

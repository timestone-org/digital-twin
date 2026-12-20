"""验证 OPC UA 初值补读、早到通知与重复地址分发契约。"""

import asyncio
from datetime import UTC, datetime

import pytest
from asyncua import ua

from collector_server.apps.collect.drivers.base import PointSpec
from unit.opcua_driver_fakes import (
    MAX_NODES,
    NOW_MS,
    make_driver,
    make_readings,
    make_spec,
)


async def test_first_notification_before_subscribe_returns_is_kept() -> None:
    """验证订阅返回前到达的首条通知不会被丢弃。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    client.subscription.notifications = {
        "ns=2;s=stable": ua.DataValue(Value=ua.Variant(21.5))
    }
    client.read_errors["ns=2;s=stable"] = TimeoutError()
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    assert seen == [("stable", 21.5, NOW_MS, "good")]
    assert client.asked == [(int(ua.AttributeIds.Value), ["ns=2;s=stable"])]


async def test_every_subscribed_point_is_actively_read_at_start() -> None:
    """验证每个订阅点位在订阅启动时均会主动发起初值读取。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    reading = ua.DataValue(Value=ua.Variant(21.5))
    client.values = {"ns=2;s=stable": reading}
    client.subscription.notifications = {"ns=2;s=stable": reading}
    await driver.subscribe([make_spec("stable")], lambda *_: None)
    assert client.asked == [(int(ua.AttributeIds.Value), ["ns=2;s=stable"])]


async def test_one_address_notifies_every_point_bound_to_it() -> None:
    """验证同一节点地址的变更通知会分发给所有绑定的点位。"""
    driver, clients = make_driver()
    await driver.connect()
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable"), PointSpec("alias", "ns=2;s=stable", 1000)],
        lambda *item: seen.append(item),
    )
    seen.clear()
    client = clients[0]
    client.subscription.notify(
        client.get_node(ua.NodeId.from_string("ns=2;s=stable")),
        ua.DataValue(Value=ua.Variant(21.5)),
    )
    assert sorted(seen) == [
        ("alias", 21.5, NOW_MS, "good"),
        ("stable", 21.5, NOW_MS, "good"),
    ]


@pytest.mark.parametrize("value", [0.0, False], ids=["zero", "false"])
async def test_initial_read_preserves_zero_and_false(value: object) -> None:
    """验证初值补读完整保留零值与布尔假值。

    Args: value。
    """
    driver, clients = make_driver()
    await driver.connect()
    clients[0].values = {"ns=2;s=stable": ua.DataValue(Value=ua.Variant(value))}
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    assert seen == [("stable", value, NOW_MS, "good")]


async def test_initial_read_preserves_device_timestamp_and_bad_quality() -> (
    None
):
    """验证初值补读保留设备源时间戳与 bad 质量。"""
    driver, clients = make_driver()
    await driver.connect()
    clients[0].values = {
        "ns=2;s=stable": ua.DataValue(
            Value=ua.Variant(0.0),
            SourceTimestamp=datetime(2026, 1, 1, tzinfo=UTC),
            StatusCode_=ua.StatusCode(ua.StatusCodes.BadNoCommunication),
        )
    }
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    assert seen == [("stable", 0.0, 1_767_225_600_000, "bad")]


async def test_initial_read_batches_keep_every_point_aligned() -> None:
    """验证分批初值补读保持每个点位与其读数正确对齐。"""
    driver, clients = make_driver()
    await driver.connect()
    codes = [f"p{index}" for index in range(MAX_NODES + 1)]
    clients[0].max_nodes_per_read = MAX_NODES
    clients[0].values = make_readings(codes)
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec(code) for code in codes], lambda *item: seen.append(item)
    )
    assert seen == [
        (code, float(index), NOW_MS, "good") for index, code in enumerate(codes)
    ]
    assert [len(addresses) for _, addresses in clients[0].asked] == [
        MAX_NODES,
        1,
    ]


async def test_initial_read_refreshes_early_notifications() -> None:
    """验证初值补读结果会刷新此前已收到的早到通知。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    client.subscription.notifications = {
        "ns=2;s=notified": ua.DataValue(Value=ua.Variant(1.0))
    }
    client.values = {
        "ns=2;s=notified": ua.DataValue(Value=ua.Variant(1.5)),
        "ns=2;s=stable": ua.DataValue(Value=ua.Variant(2.0)),
    }
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("notified"), make_spec("stable")],
        lambda *item: seen.append(item),
    )
    assert seen == [
        ("notified", 1.0, NOW_MS, "good"),
        ("notified", 1.5, NOW_MS, "good"),
        ("stable", 2.0, NOW_MS, "good"),
    ]
    assert client.asked == [
        (int(ua.AttributeIds.Value), ["ns=2;s=notified", "ns=2;s=stable"])
    ]


async def test_a_notification_during_initial_read_wins_over_the_read() -> None:
    """验证初值补读期间到达的新通知优先于本次初值读结果。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    client.values = {"ns=2;s=stable": ua.DataValue(Value=ua.Variant(1.0))}
    client.on_read = lambda: client.subscription.notify(
        client.get_node(ua.NodeId.from_string("ns=2;s=stable")),
        ua.DataValue(Value=ua.Variant(2.0)),
    )
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    assert seen == [("stable", 2.0, NOW_MS, "good")]


async def test_a_failed_initial_batch_does_not_block_later_batches() -> None:
    """验证单个初值补读批次失败不阻塞后续批次及订阅通知。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    codes = [f"p{index}" for index in range(MAX_NODES + 1)]
    client.values = make_readings(codes)
    client.read_errors["ns=2;s=p0"] = TimeoutError()
    seen: list[tuple[str, object, int, str]] = []
    result = await driver.subscribe(
        [make_spec(code) for code in codes], lambda *item: seen.append(item)
    )
    assert result.accepted == tuple(codes)
    assert seen == [("p100", 100.0, NOW_MS, "good")]
    client.subscription.notify(
        client.get_node(ua.NodeId.from_string("ns=2;s=p0")),
        ua.DataValue(Value=ua.Variant(1.0)),
    )
    assert seen[-1] == ("p0", 1.0, NOW_MS, "good")


async def test_cancelling_initial_read_propagates() -> None:
    """验证初值补读遭遇取消异常时向上透传。"""
    driver, clients = make_driver()
    await driver.connect()
    clients[0].read_errors["ns=2;s=stable"] = asyncio.CancelledError()
    with pytest.raises(asyncio.CancelledError):
        await driver.subscribe([make_spec("stable")], lambda *_: None)


async def test_initial_read_timeout_preserves_subscription(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证初值补读超时时取消读取但保留已建立的订阅。

    Args: monkeypatch。
    """
    driver, clients = make_driver(request_s=0.01)
    await driver.connect()
    was_cancelled = asyncio.Event()

    async def hang(*_: object) -> list[ua.DataValue]:
        """持续挂起直至取消并记录取消事件。

        Args: _。
        """
        try:
            await asyncio.Event().wait()
        finally:
            was_cancelled.set()
        return []

    monkeypatch.setattr(clients[0], "read_attributes", hang)
    result = await driver.subscribe([make_spec("stable")], lambda *_: None)
    assert result.accepted == ("stable",)
    assert was_cancelled.is_set()


async def test_rejected_points_are_not_read_or_kept_in_the_notifier() -> None:
    """验证被拒绝的订阅点位不参与初值补读且不保留在通知映射中。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    client.subscription.rejected["ns=2;s=rejected"] = ua.StatusCode(
        ua.StatusCodes.BadNodeIdUnknown
    )
    client.values = {"ns=2;s=stable": ua.DataValue(Value=ua.Variant(1.0))}
    seen: list[tuple[str, object, int, str]] = []
    result = await driver.subscribe(
        [make_spec("rejected"), make_spec("stable")],
        lambda *item: seen.append(item),
    )
    client.subscription.notify(
        client.get_node(ua.NodeId.from_string("ns=2;s=rejected")),
        ua.DataValue(Value=ua.Variant(2.0)),
    )
    assert result.accepted == ("stable",)
    assert [item.point_code for item in result.rejected] == ["rejected"]
    assert client.asked == [(int(ua.AttributeIds.Value), ["ns=2;s=stable"])]
    assert seen == [("stable", 1.0, NOW_MS, "good")]


async def test_failed_subscription_drops_provisional_mappings() -> None:
    """验证订阅失败后清除临时建立的通知映射。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    client.subscription.error = TimeoutError()
    seen: list[tuple[str, object, int, str]] = []
    with pytest.raises(TimeoutError):
        await driver.subscribe(
            [make_spec("stable")], lambda *item: seen.append(item)
        )
    client.subscription.notify(
        client.get_node(ua.NodeId.from_string("ns=2;s=stable")),
        ua.DataValue(Value=ua.Variant(2.0)),
    )
    assert seen == []
    assert client.asked == []


async def test_unsubscribing_one_alias_keeps_the_other_active() -> None:
    """验证退订共享地址的一个别名时其余别名仍继续接收通知。"""
    driver, clients = make_driver()
    await driver.connect()
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable"), PointSpec("alias", "ns=2;s=stable", 1000)],
        lambda *item: seen.append(item),
    )
    assert await driver.unsubscribe(["stable"]) == 1
    seen.clear()
    client = clients[0]
    client.subscription.notify(
        client.get_node(ua.NodeId.from_string("ns=2;s=stable")),
        ua.DataValue(Value=ua.Variant(2.0)),
    )
    assert seen == [("alias", 2.0, NOW_MS, "good")]


async def test_rejected_alias_never_receives_an_early_notification() -> None:
    """验证被拒绝的别名点位不会收到共享地址的早到通知。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    client.values = {"ns=2;s=stable": ua.DataValue(Value=ua.Variant(1.0))}
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    seen.clear()
    client.subscription.notifications = {
        "ns=2;s=stable": ua.DataValue(Value=ua.Variant(2.0))
    }
    client.subscription.rejected["ns=2;s=stable"] = ua.StatusCode(
        ua.StatusCodes.BadTooManyMonitoredItems
    )
    result = await driver.subscribe(
        [PointSpec("alias", "ns=2;s=stable", 1000)],
        lambda *item: seen.append(item),
    )
    assert result.accepted == ()
    assert seen == [("stable", 2.0, NOW_MS, "good")]


async def test_adding_points_only_seeds_the_new_points() -> None:
    """验证追加订阅时仅对新增点位执行初值补读。"""
    driver, clients = make_driver()
    await driver.connect()
    client = clients[0]
    client.values = make_readings(["stable", "added"])
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    client.asked.clear()
    seen.clear()
    await driver.subscribe(
        [make_spec("added")], lambda *item: seen.append(item)
    )
    assert client.asked == [(int(ua.AttributeIds.Value), ["ns=2;s=added"])]
    assert seen == [("added", 1.0, NOW_MS, "good")]


async def test_reconnecting_reads_fresh_initial_values() -> None:
    """验证断线重连并重新订阅后会读取新的初值。"""
    driver, clients = make_driver()
    await driver.connect()
    clients[0].values = {"ns=2;s=stable": ua.DataValue(Value=ua.Variant(1.0))}
    seen: list[tuple[str, object, int, str]] = []
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    await driver.disconnect()
    await driver.connect()
    clients[1].values = {"ns=2;s=stable": ua.DataValue(Value=ua.Variant(2.0))}
    await driver.subscribe(
        [make_spec("stable")], lambda *item: seen.append(item)
    )
    assert seen == [
        ("stable", 1.0, NOW_MS, "good"),
        ("stable", 2.0, NOW_MS, "good"),
    ]

"""验证 OPC UA 驱动的点位解析、分组、句柄合并、读数对齐与浏览成树契约。"""

import asyncio

import pytest
from asyncua import ua
from asyncua.ua.uaerrors import (
    BadIdentityTokenRejected,
    BadNotWritable,
    BadTimeout,
    BadTypeMismatch,
    BadUnexpectedError,
    BadUserAccessDenied,
)

from collector_server.apps.collect.drivers.base import (
    DriverError,
    DriverNotConnected,
    PointNotLoaded,
    PointSpec,
)
from collector_server.apps.collect.drivers.opcua import driver as opcua_driver
from unit.opcua_driver_fakes import (
    MAX_NODES,
    NOW_MS,
    FakeClient,
    FakeNode,
    grant_server_session,
    make_child,
    make_driver,
    make_readings,
    make_spec,
)


def test_unparsable_address_is_rejected_alone() -> None:
    """验证无法解析的地址仅拒绝自身而不影响合法点位。"""
    resolved, rejected = opcua_driver.resolve_points(
        [
            make_spec("good"),
            PointSpec(
                point_code="broken", address="乱写", sampling_interval_ms=1000
            ),
        ]
    )
    assert [item.point.point_code for item in resolved] == ["good"]
    assert [item.point_code for item in rejected] == ["broken"]


def test_points_are_grouped_by_sampling_interval() -> None:
    """验证已解析点位按采样周期分组。"""
    resolved, _ = opcua_driver.resolve_points(
        [
            make_spec("fast", 200),
            make_spec("slow", 2000),
            make_spec("fast2", 200),
        ]
    )
    grouped = opcua_driver.group_by_interval(resolved)
    assert [(interval, len(batch)) for interval, batch in grouped] == [
        (200, 2),
        (2000, 1),
    ]


def test_publish_interval_never_goes_below_the_floor() -> None:
    """验证计算出的发布周期不低于最小下限。"""
    resolved, _ = opcua_driver.resolve_points([make_spec("fast", 50)])
    driver, _ = make_driver()
    assert (
        driver._target_publish_interval_ms(resolved)
        == opcua_driver.MIN_PUBLISH_INTERVAL_MS
    )


def test_opcua_driver_revoke_is_idempotent() -> None:
    """验证 OPC UA 驱动实现 Driver 协议的 revoke 方法且可重复调用。"""
    driver, _ = make_driver()
    assert driver.revoke() is None
    assert driver.revoke() is None


def test_status_code_in_the_handle_table_counts_as_rejected() -> None:
    """验证句柄表中返回状态码的点位被计为拒绝。"""
    resolved, _ = opcua_driver.resolve_points([make_spec("a"), make_spec("b")])
    accepted, rejected = opcua_driver.merge_handles(
        resolved, [7, ua.StatusCode(0x80340000)]
    )
    assert accepted == {"a": 7}
    assert [item.point_code for item in rejected] == ["b"]


def test_missing_handle_counts_as_rejected() -> None:
    """验证缺少对应句柄的点位被计为拒绝并标记原因。"""
    resolved, _ = opcua_driver.resolve_points([make_spec("a"), make_spec("b")])
    accepted, rejected = opcua_driver.merge_handles(resolved, [7])
    assert accepted == {"a": 7}
    assert [item.detail for item in rejected] == ["no_handle"]


def test_samples_keep_the_requested_order() -> None:
    """验证对齐后的采样列表保持请求点位的原始顺序。"""
    values = [
        ua.DataValue(Value=ua.Variant(1.5)),
        ua.DataValue(Value=ua.Variant(2.5)),
    ]
    aligned = opcua_driver.align_samples(
        ["a", "unknown", "b"], ["a", "b"], values, now_ms=NOW_MS
    )
    assert aligned == [
        (1.5, NOW_MS, "good"),
        (None, NOW_MS, "bad"),
        (2.5, NOW_MS, "good"),
    ]


def test_variable_nodes_are_leaves_in_the_browse_tree() -> None:
    """验证浏览结果中变量节点为叶子节点且对象节点存在子节点。"""
    variable = ua.ReferenceDescription(
        NodeId=ua.ExpandedNodeId(Identifier="Temp1", NamespaceIndex=2),
        BrowseName=ua.QualifiedName("Temp1", 2),
        NodeClass_=ua.NodeClass.Variable,
    )
    folder = ua.ReferenceDescription(
        NodeId=ua.ExpandedNodeId(Identifier="Dev", NamespaceIndex=2),
        BrowseName=ua.QualifiedName("Dev", 2),
        NodeClass_=ua.NodeClass.Object,
    )
    items = opcua_driver.browse_items([variable, folder])
    assert [
        (item.name, item.is_variable, item.has_children) for item in items
    ] == [
        ("Temp1", True, False),
        ("Dev", False, True),
    ]


def test_capabilities_declare_all_three_abilities() -> None:
    """验证驱动声明订阅、浏览与写值三项能力。"""
    made, _ = make_driver()
    assert made.capabilities == opcua_driver.CAPABILITIES


async def test_reading_before_connecting_is_refused() -> None:
    """验证未连接状态下执行读取被拒绝。"""
    made, _ = make_driver()
    with pytest.raises(DriverNotConnected):
        await made.read_many(["a"])


async def test_writing_an_unregistered_point_is_refused() -> None:
    """验证向未加载点位执行写值被拒绝。"""
    made, _ = make_driver()
    await made.connect()
    with pytest.raises(PointNotLoaded):
        await made.write("nobody", 1)


@pytest.mark.parametrize(
    "refusal", [BadTypeMismatch, BadNotWritable, BadUserAccessDenied]
)
async def test_protocol_write_refusal_reports_a_confirmed_rejection(
    refusal: type[Exception], monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证协议明确拒绝写值时抛出确认拒绝错误。

    Args: refusal, monkeypatch。
    """

    async def rejected(_node: FakeNode, _value: object) -> None:
        """抛出指定的协议写值拒绝异常。

        Args: _node, _value。
        """
        raise refusal()

    monkeypatch.setattr(FakeNode, "write_value", rejected)
    made, built = make_driver()
    try:
        await made.connect()
        made.load_points([make_spec("outlet_temp")])
        with pytest.raises(DriverError, match="设备明确拒绝") as error:
            await made.write("outlet_temp", 21.5)
        assert error.value.reason == "write_rejected"
        assert built[0].built["ns=2;s=outlet_temp"].written == []
    finally:
        await made.disconnect()


@pytest.mark.parametrize(
    "failure",
    [
        BadUnexpectedError,
        BadIdentityTokenRejected,
        BadTimeout,
        ConnectionResetError,
        TimeoutError,
    ],
)
async def test_unconfirmed_native_write_errors_remain_unconfirmed(
    failure: type[Exception], monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证无法确认结果的底层写异常原样向上抛出。

    Args: failure, monkeypatch。
    """

    async def lost_reply(node: FakeNode, value: object) -> None:
        """记录写入值后抛出指定的未确认异常。

        Args: node, value。
        """
        node.written.append(value)
        raise failure()

    monkeypatch.setattr(FakeNode, "write_value", lost_reply)
    made, built = make_driver()
    try:
        await made.connect()
        made.load_points([make_spec("outlet_temp")])
        with pytest.raises(failure):
            await made.write("outlet_temp", 21.5)
        assert built[0].built["ns=2;s=outlet_temp"].written == [21.5]
    finally:
        await made.disconnect()


async def test_write_with_no_connection_has_no_native_client() -> None:
    """验证未连接时写值会拒绝且不会创建底层客户端。"""
    made, built = make_driver()
    made.load_points([make_spec("outlet_temp")])
    with pytest.raises(DriverNotConnected):
        await made.write("outlet_temp", 21.5)
    assert built == []


async def test_write_reaches_the_node_of_the_registered_address() -> None:
    """验证写值请求送达点位已注册地址对应的节点。"""
    made, built = make_driver()
    await made.connect()
    made.load_points([make_spec("outlet_temp")])
    await made.write("outlet_temp", 21.5)
    node = built[0].built["ns=2;s=outlet_temp"]
    assert node.written == [21.5]


async def test_heartbeat_asks_the_connection() -> None:
    """验证健康检查会调用底层连接探活。"""
    made, built = make_driver()
    await made.connect()
    await made.healthcheck()
    assert built[0].is_checked is True


async def test_heartbeat_detects_subscription_expiry() -> None:
    """验证健康检查能识别订阅状态异常并判定断连。"""
    made, built = make_driver()
    await made.connect()
    await made.subscribe([make_spec("stable")], lambda *_: None)
    built[0].subscription.notify_status(
        ua.StatusCode(ua.StatusCodes.BadTimeout)
    )

    with pytest.raises(DriverNotConnected, match="BadTimeout"):
        await made.healthcheck()


async def test_heartbeat_preserves_a_subscription_with_good_status() -> None:
    """验证订阅状态正常时健康检查保持通过。"""
    made, built = make_driver()
    await made.connect()
    await made.subscribe([make_spec("stable")], lambda *_: None)
    built[0].subscription.notify_status(ua.StatusCode(ua.StatusCodes.Good))

    await made.healthcheck()
    assert built[0].is_checked is True


async def test_a_connect_timeout_closes_the_half_open_socket() -> None:
    """验证连接超时后关闭半开套接字。"""
    made, built = make_driver(connect_s=0.01, is_connect_hung=True)
    with pytest.raises(TimeoutError):
        await made.connect()
    assert built[0].is_socket_closed is True


async def test_a_timeout_with_a_server_session_disconnects_properly() -> None:
    """验证已建立服务端会话后超时会发起正式断开。"""
    made, built = make_driver(
        connect_s=0.01, is_connect_hung=True, prepare=grant_server_session
    )
    with pytest.raises(TimeoutError):
        await made.connect()
    assert built[0].is_disconnect_requested is True


async def test_a_timeout_before_any_session_only_closes_the_socket() -> None:
    """验证未建立服务端会话前超时仅关闭套接字而不发断开请求。"""
    made, built = make_driver(connect_s=0.01, is_connect_hung=True)
    with pytest.raises(TimeoutError):
        await made.connect()
    assert built[0].is_disconnect_requested is False


async def test_a_hung_teardown_after_a_connect_timeout_is_bounded() -> None:
    """验证连接超时后的断开清理受时长限制并最终关闭套接字。"""

    def stuck_teardown(client: FakeClient) -> None:
        """构造会话建立后断开过程挂起的模拟客户端。

        Args: client。
        """
        grant_server_session(client)
        client.is_disconnect_hung = True

    made, built = make_driver(
        connect_s=0.01,
        request_s=0.01,
        is_connect_hung=True,
        prepare=stuck_teardown,
    )
    async with asyncio.timeout(2):
        with pytest.raises(TimeoutError):
            await made.connect()
    assert built[0].is_socket_closed is True


async def test_a_cancelled_connect_closes_the_half_open_socket() -> None:
    """验证连接任务被取消后关闭半开套接字。"""
    made, built = make_driver(is_connect_hung=True)
    connecting = asyncio.create_task(made.connect())
    await asyncio.sleep(0)
    connecting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await connecting
    assert built[0].is_socket_closed is True


async def test_a_successful_connect_keeps_its_socket() -> None:
    """验证连接成功后保持套接字处于打开状态。"""
    made, built = make_driver()
    await made.connect()
    assert built[0].is_socket_closed is False


async def test_disconnect_clears_the_session() -> None:
    """验证断开连接后清除会话状态并拒绝后续请求。"""
    made, built = make_driver()
    await made.connect()
    await made.disconnect()
    assert built[0].is_connected is False
    with pytest.raises(DriverNotConnected):
        await made.browse(None)


async def test_subscribe_splits_batches_per_sampling_interval() -> None:
    """验证订阅按不同采样周期拆分批次。"""
    made, built = make_driver()
    await made.connect()
    result = await made.subscribe(
        [make_spec("fast", 200), make_spec("slow", 2000)], lambda *_: None
    )
    assert set(result.accepted) == {"fast", "slow"}
    assert built[0].subscription.batches == [(1, 200.0), (1, 2000.0)]


async def test_subscribe_and_unsubscribe_chunk_monitored_items_by_limit() -> (
    None
):
    """验证同周期大批量订阅与退订按单次节点上限分片发送。"""
    made, built = make_driver()
    await made.connect()
    count = MAX_NODES * 2 + 5
    specs = [make_spec(f"p{index}", 1000) for index in range(count)]
    result = await made.subscribe(specs, lambda *_: None)
    assert len(result.accepted) == count
    assert built[0].subscription.batches == [
        (MAX_NODES, 1000.0),
        (MAX_NODES, 1000.0),
        (5, 1000.0),
    ]
    dropped = await made.unsubscribe([spec.point_code for spec in specs])
    assert dropped == count
    assert built[0].subscription.dropped_batches == [MAX_NODES, MAX_NODES, 5]


@pytest.mark.parametrize(
    "address", ["ns=-1;s=bad", "ns=65536;s=bad", "i=-1", "i=4294967296"]
)
async def test_out_of_range_node_id_does_not_block_other_points(
    address: str,
) -> None:
    """验证越界 NodeId 仅被单独拒绝且不影响其他合法点位。

    Args: address。
    """
    made, built = make_driver()
    await made.connect()
    points = [PointSpec("broken", address, 1000), make_spec("ok")]
    built[0].values["ns=2;s=ok"] = ua.DataValue(Value=ua.Variant(3.5))

    result = await made.subscribe(points, lambda *_: None)

    assert result.accepted == ("ok",)
    assert [point.point_code for point in result.rejected] == ["broken"]
    assert built[0].subscription.batches == [(1, 1000.0)]
    assert await made.read_many(["broken", "ok"]) == [
        (None, NOW_MS, "bad"),
        (3.5, NOW_MS, "good"),
    ]


async def test_subscribe_reads_a_stable_point_without_notifications() -> None:
    """验证无主动变更通知的稳定点位在订阅时获得初值回调。"""
    made, built = make_driver()
    await made.connect()
    built[0].values = {"ns=2;s=stable": ua.DataValue(Value=ua.Variant(21.5))}
    seen: list[tuple[str, object, int, str]] = []
    result = await made.subscribe(
        [make_spec("stable")], lambda *sample: seen.append(sample)
    )
    assert result.accepted == ("stable",)
    assert seen == [("stable", 21.5, NOW_MS, "good")]


async def test_subscribe_keeps_points_outside_this_batch_registered() -> None:
    """验证增量订阅不会覆盖此前已注册的其他点位。"""
    made, built = make_driver()
    await made.connect()
    made.load_points([make_spec("kept"), make_spec("added")])
    await made.subscribe([make_spec("added")], lambda *_: None)
    await made.write("kept", 1)
    assert "ns=2;s=kept" in built[0].built


async def test_unsubscribe_returns_how_many_were_really_dropped() -> None:
    """验证退订返回实际移除的点位数量。"""
    made, built = make_driver()
    await made.connect()
    await made.subscribe([make_spec("a"), make_spec("b")], lambda *_: None)
    dropped = await made.unsubscribe(["a", "never-subscribed"])
    assert dropped == 1
    assert built[0].subscription.dropped == [1]


async def test_a_failed_unsubscribe_still_stops_routing_the_points() -> None:
    """验证退订调用失败后仍停止向回调路由已退订点位。"""
    made, built = make_driver()
    await made.connect()
    seen: list[tuple[object, ...]] = []
    await made.subscribe([make_spec("a")], lambda *sample: seen.append(sample))
    seen.clear()
    subscription = built[0].subscription
    subscription.error = TimeoutError()
    with pytest.raises(TimeoutError):
        await made.unsubscribe(["a"])
    subscription.notify(
        FakeNode(ua.NodeId.from_string("ns=2;s=a")),
        ua.DataValue(Value=ua.Variant(9.5)),
    )
    assert seen == []


async def test_read_many_returns_one_entry_per_requested_point() -> None:
    """验证批量读取为每个请求点位返回一条对应样本。"""
    made, built = make_driver()
    await made.connect()
    made.load_points([make_spec("a")])
    built[0].values = {"ns=2;s=a": ua.DataValue(Value=ua.Variant(3.5))}
    samples = await made.read_many(["a", "unregistered"])
    assert samples == [(3.5, NOW_MS, "good"), (None, NOW_MS, "bad")]


async def test_read_many_without_any_known_point_asks_nobody() -> None:
    """验证无已注册点位时批量读取不向服务端发起查询。"""
    made, built = make_driver()
    await made.connect()
    samples = await made.read_many(["ghost"])
    assert samples == [(None, NOW_MS, "bad")]
    assert built[0].built == {}


async def test_read_many_splits_batches_at_max_nodes_per_read() -> None:
    """验证批量读取按单次最大节点数拆分请求并完整返回全部样本。"""
    made, built = make_driver()
    await made.connect()
    codes = [f"p{index}" for index in range(MAX_NODES + 1)]
    made.load_points([make_spec(code) for code in codes])
    built[0].values = make_readings(codes)
    built[0].max_nodes_per_read = MAX_NODES
    samples = await made.read_many(codes)
    assert samples == [
        (float(index), NOW_MS, "good") for index in range(len(codes))
    ]


async def test_read_many_keeps_the_order_across_the_batch_seam() -> None:
    """验证批量读取跨分片边界保持请求与响应的顺序一致。"""
    made, built = make_driver()
    await made.connect()
    codes = [f"p{index}" for index in range(MAX_NODES + 2)]
    made.load_points([make_spec(code) for code in codes])
    built[0].values = make_readings(codes)
    built[0].max_nodes_per_read = MAX_NODES
    await made.read_many(codes)
    assert [len(asked) for _, asked in built[0].asked] == [MAX_NODES, 2]


@pytest.mark.parametrize("response_size", [MAX_NODES - 1, MAX_NODES + 1])
async def test_read_many_discards_misaligned_batch_only(
    response_size: int,
) -> None:
    """验证仅丢弃响应长度错位的批次而不影响其他正常批次。

    Args: response_size。
    """
    made, built = make_driver()
    await made.connect()
    codes = [f"p{index}" for index in range(MAX_NODES + 2)]
    made.load_points([make_spec(code) for code in codes])
    built[0].values = make_readings(codes)
    built[0].read_responses["ns=2;s=p0"] = [
        ua.DataValue(Value=ua.Variant(900.0))
    ] * response_size

    assert await made.read_many(codes) == [
        *([(None, NOW_MS, "bad")] * MAX_NODES),
        (float(MAX_NODES), NOW_MS, "good"),
        (float(MAX_NODES + 1), NOW_MS, "good"),
    ]


async def test_browse_from_the_root_uses_the_objects_folder() -> None:
    """验证从根节点浏览时以 Objects 目录作为起点。"""
    made, built = make_driver()
    await made.connect()
    built[0].nodes.objects.children = [
        ua.ReferenceDescription(
            NodeId=ua.ExpandedNodeId(Identifier="Dev", NamespaceIndex=2),
            BrowseName=ua.QualifiedName("Dev", 2),
            NodeClass_=ua.NodeClass.Object,
        )
    ]
    items = await made.browse(None)
    assert [item.address for item in items] == ["ns=2;s=Dev"]


async def test_browse_asks_the_field_what_type_each_variable_is() -> None:
    """验证浏览结果查询并填充各变量节点的数据类型。"""
    made, built = make_driver()
    await made.connect()
    built[0].nodes.objects.children = [
        make_child("Temp", is_variable=True),
        make_child("Name", is_variable=True),
        make_child("Dev", is_variable=False),
    ]
    built[0].types = {
        "ns=2;s=Temp": ua.ObjectIds.Double,
        "ns=2;s=Name": ua.ObjectIds.String,
    }
    items = await made.browse(None)
    assert [(item.address, item.data_type) for item in items] == [
        ("ns=2;s=Temp", "float"),
        ("ns=2;s=Name", "string"),
        ("ns=2;s=Dev", None),
    ]


async def test_browse_only_asks_about_the_variables() -> None:
    """验证浏览过程仅对变量节点查询数据类型。"""
    made, built = make_driver()
    await made.connect()
    built[0].nodes.objects.children = [
        make_child("Temp", is_variable=True),
        make_child("Dev", is_variable=False),
    ]
    await made.browse(None)
    assert built[0].asked == [(int(ua.AttributeIds.DataType), ["ns=2;s=Temp"])]


async def test_a_layer_without_variables_costs_no_extra_round_trip() -> None:
    """验证不含变量节点的层级浏览不会发起数据类型查询。"""
    made, built = make_driver()
    await made.connect()
    built[0].nodes.objects.children = [make_child("Dev", is_variable=False)]
    await made.browse(None)
    assert built[0].asked == []


async def test_the_type_read_is_split_into_batches() -> None:
    """验证数据类型批量查询按单次节点上限拆分批次。"""
    made, built = make_driver()
    await made.connect()
    count = MAX_NODES + 1
    built[0].nodes.objects.children = [
        make_child(f"T{index}", is_variable=True) for index in range(count)
    ]
    await made.browse(None)
    assert [len(addresses) for _, addresses in built[0].asked] == [
        MAX_NODES,
        1,
    ]


async def test_the_tree_still_comes_back_when_types_cannot_be_read() -> None:
    """验证数据类型查询失败时仍返回浏览树且类型留空。"""
    made, built = make_driver()
    await made.connect()
    built[0].nodes.objects.children = [make_child("Temp", is_variable=True)]
    built[0].type_error = TimeoutError()
    items = await made.browse(None)
    assert [(item.address, item.data_type) for item in items] == [
        ("ns=2;s=Temp", None)
    ]


async def test_browse_from_a_parent_addresses_that_node() -> None:
    """验证指定父节点浏览时以对应节点作为起点。"""
    made, built = make_driver()
    await made.connect()
    items = await made.browse("ns=2;s=Dev")
    assert items == []
    assert "ns=2;s=Dev" in built[0].built


async def test_subscribe_updates_publish_interval_for_faster_points() -> None:
    """验证订阅周期变化时发布周期按最快活跃点位同步收敛。"""
    made, built = make_driver()
    await made.connect()
    await made.subscribe([make_spec("slow", 60_000)], lambda *_: None)
    assert built[0].subscription.period == 60_000
    assert built[0].subscription.updated == []

    await made.subscribe([make_spec("fast", 200)], lambda *_: None)
    assert len(built[0].subscription.updated) == 1
    assert built[0].subscription.updated[0].RequestedPublishingInterval == 200.0
    assert built[0].subscription.period == 200.0

    await made.subscribe([make_spec("other_slow", 10_000)], lambda *_: None)
    assert len(built[0].subscription.updated) == 1

    await made.unsubscribe(["fast", "slow"])
    await made.subscribe([make_spec("slow", 500)], lambda *_: None)
    assert len(built[0].subscription.updated) == 2
    assert built[0].subscription.updated[1].RequestedPublishingInterval == 500.0

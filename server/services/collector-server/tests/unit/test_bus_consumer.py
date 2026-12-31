"""验证命令总线各动作应答、超期丢弃与异常回复契约。"""

import logging
from typing import Any
from uuid import UUID, uuid4

import pytest

from collector_server.apps.collect.bus.consumer import (
    CommandConsumer,
    CommandOptions,
)
from collector_server.apps.collect.drivers.base import (
    BrowseContinuationInvalid,
    BrowseItem,
    BrowsePageTooLarge,
    DriverCapabilities,
)
from collectwire import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_READ,
    ACTION_WRITE,
    REASON_WRITE_OUTCOME_UNKNOWN,
    STATUS_ERROR,
    STATUS_OK,
)
from lib.logging import current_log_context

NOW_MS = 1_767_323_045_000  # 测试基准时间戳（毫秒）
LATER_MS = NOW_MS + 10_000  # 未过期截止时间戳（毫秒）
SOURCE_ID = UUID("0192f000-0000-7000-8000-000000000001")  # 测试数据源标识


class FakeTransport:
    """记录应答并按序吐出请求的测试命令总线桩。"""

    def __init__(self, requests: list[dict[str, Any]] | None = None) -> None:
        """初始化测试传输桩及预设请求列表。

        Args: requests。
        """
        self.requests = requests or []
        self.replies: list[tuple[str, dict[str, Any]]] = []
        self.blocked_s: list[float] = []
        self.ttls_s: list[int] = []

    async def take(self, *, block_s: float) -> dict[str, Any] | None:
        """取出下一条待处理请求并记录阻塞时长。

        Args: block_s。
        """
        self.blocked_s.append(block_s)
        if not self.requests:
            return None
        return self.requests.pop(0)

    async def reply(self, request_id: str, payload: Any, *, ttl_s: int) -> None:
        """记录指定请求的应答内容及过期时间。

        Args: request_id, payload, ttl_s。
        """
        self.ttls_s.append(ttl_s)
        self.replies.append((request_id, dict(payload)))

    async def close(self) -> None:
        """关闭测试传输桩。"""
        return None  # noqa: RET501


class FakeLocator:
    """按数据源标识返回对应会话的测试定位器。"""

    def __init__(
        self, sessions: dict[UUID, Any], *, is_leader: bool = True
    ) -> None:
        """初始化会话映射与主备角色状态。

        Args: sessions, is_leader。
        """
        self.sessions = sessions
        self.is_leader = is_leader

    def session_of(self, source_id: UUID) -> Any:
        """查找指定数据源标识对应的会话。

        Args: source_id。
        """
        return self.sessions.get(source_id)


class FakeSession:
    """承载驱动实例与在线状态的测试会话桩。"""

    def __init__(self, driver: Any, *, is_online: bool = True) -> None:
        """初始化会话关联的驱动与在线标记。

        Args: driver, is_online。
        """
        self.driver = driver
        self.is_online = is_online


def _consumer(
    transport: FakeTransport,
    sessions: dict[UUID, Any],
    *,
    locator: FakeLocator | None = None,
) -> Any:
    """构造绑定测试传输桩与定位器的命令消费者。

    Args: transport, sessions, locator。
    """
    return CommandConsumer(
        transport=transport,
        locator=locator or FakeLocator(sessions),
        options=CommandOptions(block_s=0.01, reply_ttl_s=60),
        clock=lambda: NOW_MS,
    )


def _request(action: str, **extra: Any) -> dict[str, Any]:
    """构造带默认字段的命令请求信封。

    Args: action, extra。
    """
    envelope: dict[str, Any] = {
        "request_id": "req-1",
        "action": action,
        "source_id": str(SOURCE_ID),
        "deadline_ms": LATER_MS,
    }
    envelope.update(extra)
    return envelope


async def test_browse_returns_the_address_space_items(driver: Any) -> None:
    """验证 browse 动作返回驱动提供的地址空间条目。

    Args: driver。
    """
    driver.items = [
        BrowseItem(
            address="ns=2;s=Dev",
            name="Dev",
            has_children=True,
            is_variable=False,
        )
    ]
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    assert await consumer.handle_once() is True
    _, payload = transport.replies[0]
    assert payload["status"] == STATUS_OK
    assert payload["data"]["items"][0]["address"] == "ns=2;s=Dev"


async def test_a_legacy_browse_request_never_silently_truncates_the_folder(
    driver: Any,
) -> None:
    """验证未分页的 browse 请求超限报错而非静默截断。

    Args: driver。
    """
    driver.items = [
        BrowseItem(
            address=f"ns=2;s=Point{index}",
            name=f"Point{index}",
            has_children=False,
            is_variable=True,
        )
        for index in range(201)
    ]
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    payload = transport.replies[0][1]
    assert payload["status"] == STATUS_ERROR
    assert payload["reason"] == "browse_page_too_large"


async def test_a_paged_browse_request_preserves_the_continuation(
    driver: Any,
) -> None:
    """验证分页 browse 请求保留续传游标与剩余标记。

    Args: driver。
    """
    driver.items = [
        BrowseItem(
            address=f"ns=2;s=Point{index}",
            name=f"Point{index}",
            has_children=False,
            is_variable=True,
        )
        for index in range(201)
    ]
    transport = FakeTransport([_request(ACTION_BROWSE, limit=200)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    payload = transport.replies[0][1]
    assert payload["status"] == STATUS_OK
    assert len(payload["data"]["items"]) == 200
    assert payload["data"]["continuation_token"] == "200"
    assert payload["data"]["has_more"] is True


async def test_browse_carries_the_value_type_of_each_variable(
    driver: Any,
) -> None:
    """验证 browse 结果透传变量类型并保持缺失类型为 null。

    Args: driver。
    """
    driver.items = [
        BrowseItem(
            address="ns=2;s=Temp",
            name="Temp",
            has_children=False,
            is_variable=True,
            data_type="float",
        ),
        BrowseItem(
            address="ns=2;s=Note",
            name="Note",
            has_children=False,
            is_variable=True,
        ),
    ]
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    items = transport.replies[0][1]["data"]["items"]
    assert [one["data_type"] for one in items] == ["float", None]


async def test_browse_subtree_replies_flat_items_that_know_their_parent(
    driver: Any,
) -> None:
    """验证子树浏览返回包含 parent 标识的平铺条目列表。

    Args: driver。
    """
    driver.items = [
        BrowseItem(
            address="ns=2;s=Dev",
            name="Dev",
            has_children=True,
            is_variable=False,
        ),
        BrowseItem(
            address="ns=2;s=Dev.Temp",
            name="Temp",
            has_children=False,
            is_variable=True,
        ),
    ]
    transport = FakeTransport(
        [_request(ACTION_BROWSE_SUBTREE, parent="ns=2;s=Ch")]
    )
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    data = transport.replies[0][1]["data"]
    assert [(one["parent"], one["address"]) for one in data["items"]] == [
        ("ns=2;s=Ch", "ns=2;s=Dev"),
        ("ns=2;s=Ch", "ns=2;s=Dev.Temp"),
    ]
    assert data["is_truncated"] is False


async def test_read_replies_one_sample_per_requested_point(driver: Any) -> None:
    """验证 read 动作按请求点位逐条返回采样结果。

    Args: driver。
    """
    driver.samples = [(21.5, NOW_MS, "good")]
    transport = FakeTransport(
        [_request(ACTION_READ, point_codes=["outlet_temp"])]
    )
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert transport.replies[0][1]["data"]["samples"] == [
        {
            "point_code": "outlet_temp",
            "value": 21.5,
            "ts_ms": NOW_MS,
            "quality": "good",
        }
    ]


async def test_read_skips_deferred_none_samples(driver: Any) -> None:
    """验证 read 动作跳过驱动返回的延后空样本。

    Args: driver。
    """
    driver.samples = [(21.5, NOW_MS, "good"), None]
    transport = FakeTransport(
        [_request(ACTION_READ, point_codes=["outlet_temp", "deferred_temp"])]
    )
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert transport.replies[0][1]["status"] == STATUS_OK
    assert transport.replies[0][1]["data"]["samples"] == [
        {
            "point_code": "outlet_temp",
            "value": 21.5,
            "ts_ms": NOW_MS,
            "quality": "good",
        }
    ]


async def test_write_reaches_the_driver(driver: Any) -> None:
    """验证 write 动作将目标点位和写入值转发给驱动并回复成功。

    Args: driver。
    """
    transport = FakeTransport(
        [_request(ACTION_WRITE, point_code="setpoint", value=22)]
    )
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert driver.writes == [("setpoint", 22)]
    assert transport.replies[0][1]["status"] == STATUS_OK


async def test_a_device_write_that_times_out_reports_an_unconfirmed_outcome(
    driver: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证写值超时时返回结果未确认错误原因。

    Args: driver, monkeypatch。
    """

    async def accept_then_lose_reply(code: str, value: object) -> None:
        """记录写入后抛出超时异常以模拟回执丢失。

        Args: code, value。
        """
        driver.writes.append((code, value))
        raise TimeoutError("假设备已写值，回执丢失")

    monkeypatch.setattr(driver, "write", accept_then_lose_reply)
    transport = FakeTransport(
        [_request(ACTION_WRITE, point_code="setpoint", value=22)]
    )
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert driver.writes == [("setpoint", 22)]
    assert transport.replies[0][1]["status"] == STATUS_ERROR
    assert transport.replies[0][1]["reason"] == REASON_WRITE_OUTCOME_UNKNOWN


async def test_write_without_a_point_code_is_refused(driver: Any) -> None:
    """验证缺少点位编码的 write 请求被拒绝。

    Args: driver。
    """
    transport = FakeTransport([_request(ACTION_WRITE, value=22)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert transport.replies[0][1]["reason"] == "missing_point_code"


async def test_an_unknown_action_is_refused_by_name(driver: Any) -> None:
    """验证未知动作名被拒绝并返回 unknown_action 原因。

    Args: driver。
    """
    transport = FakeTransport([_request("teleport")])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert transport.replies[0][1]["reason"] == "unknown_action"


async def test_a_source_without_a_session_answers_offline() -> None:
    """验证无对应会话的数据源请求返回离线错误。"""
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(transport, {})
    await consumer.handle_once()
    payload = transport.replies[0][1]
    assert payload["status"] == STATUS_ERROR
    assert payload["reason"] == "source_offline"


async def test_a_session_that_is_not_connected_answers_offline(
    driver: Any,
) -> None:
    """验证会话未连接时返回离线错误。

    Args: driver。
    """
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(
        transport, {SOURCE_ID: FakeSession(driver, is_online=False)}
    )
    await consumer.handle_once()
    assert transport.replies[0][1]["reason"] == "source_offline"


async def test_a_protocol_without_browse_says_so_instead_of_answering_empty(
    build_driver: Any,
) -> None:
    """验证不支持浏览的驱动返回 browse_unsupported 而非空列表。

    Args: build_driver。
    """
    driver = build_driver(
        capabilities=DriverCapabilities(
            is_subscribe_supported=True,
            is_browse_supported=False,
            is_write_supported=False,
        )
    )
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    payload = transport.replies[0][1]
    assert payload["status"] == STATUS_ERROR
    assert payload["reason"] == "browse_unsupported"


async def test_an_expired_request_is_dropped_without_an_answer(
    driver: Any,
) -> None:
    """验证已过期请求被直接丢弃且不发出应答。

    Args: driver。
    """
    transport = FakeTransport([_request(ACTION_BROWSE, deadline_ms=NOW_MS - 1)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert transport.replies == []


async def test_a_malformed_envelope_is_dropped(driver: Any) -> None:
    """验证字段缺失的非法请求信封被丢弃。

    Args: driver。
    """
    transport = FakeTransport([{"action": "browse"}])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    assert await consumer.handle_once() is False
    assert transport.replies == []


async def test_an_idle_bus_reports_no_work() -> None:
    """验证无待处理请求时返回未处理状态。"""
    transport = FakeTransport([])
    consumer = _consumer(transport, {})
    assert await consumer.handle_once() is False


async def test_a_driver_failure_is_answered_with_a_reason(
    build_driver: Any,
) -> None:
    """验证驱动抛出异常时返回 driver_failed 应答。

    Args: build_driver。
    """
    driver = build_driver()

    async def boom(_parent: str | None) -> list[BrowseItem]:
        """抛出运行时异常以模拟驱动故障。

        Args: _parent。
        """
        raise RuntimeError("现场炸了")

    driver.browse = boom
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(
        transport, {uuid4(): None, SOURCE_ID: FakeSession(driver)}
    )
    await consumer.handle_once()
    assert transport.replies[0][1]["reason"] == "driver_failed"


@pytest.mark.parametrize(
    "error_type", [BrowseContinuationInvalid, BrowsePageTooLarge]
)
async def test_expected_browse_rejections_are_logged_as_warnings(
    build_driver: Any,
    caplog: pytest.LogCaptureFixture,
    error_type: type[Exception],
) -> None:
    """验证预期内的浏览拒绝异常按告警级别记录日志。

    Args: build_driver, caplog, error_type。
    """
    driver = build_driver()

    async def reject(_parent: str | None) -> list[BrowseItem]:
        """抛出指定类型的预期浏览拒绝异常。

        Args: _parent。
        """
        raise error_type("请刷新文件夹")

    driver.browse = reject
    transport = FakeTransport([_request(ACTION_BROWSE)])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    with caplog.at_level(logging.WARNING):
        await consumer.handle_once()
    assert [
        record.levelno
        for record in caplog.records
        if record.getMessage() == "command_failed"
    ] == [logging.WARNING]


async def test_a_standby_leaves_requests_for_the_leader(driver: Any) -> None:
    """验证备节点不消费请求并留给主节点处理。

    Args: driver。
    """
    transport = FakeTransport([_request(ACTION_READ, point_codes=[])])
    locator = FakeLocator({SOURCE_ID: FakeSession(driver)}, is_leader=False)
    consumer = _consumer(transport, {}, locator=locator)
    assert await consumer.handle_once() is False
    assert transport.blocked_s == []
    assert transport.replies == []
    locator.is_leader = True
    assert await consumer.handle_once() is True
    assert transport.replies[0][1]["status"] == STATUS_OK


async def test_the_request_trace_is_carried_into_the_execution(
    driver: Any,
) -> None:
    """验证请求链路追踪上下文传入驱动执行并在结束后恢复。

    Args: driver。
    """
    trace_id = "4bf92f3577b34da6a3ce929d0e0e4736"
    seen: list[str | None] = []

    async def browse(_parent: str | None) -> list[BrowseItem]:
        """记录执行期间的当前 trace_id。

        Args: _parent。
        """
        seen.append(current_log_context().trace_id)
        return []

    driver.browse = browse
    transport = FakeTransport(
        [
            _request(
                ACTION_BROWSE,
                traceparent=f"00-{trace_id}-00f067aa0ba902b7-01",
            )
        ]
    )
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    await consumer.handle_once()
    assert seen == [trace_id]
    assert current_log_context().trace_id is None


async def test_an_unimplemented_action_is_logged_as_a_warning(
    driver: Any, caplog: pytest.LogCaptureFixture
) -> None:
    """验证未实现动作按约定返回未知动作原因并记录告警日志。

    Args: driver, caplog。
    """
    transport = FakeTransport([_request("validate", addresses=["ns=2;s=A"])])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    with caplog.at_level(logging.WARNING):
        await consumer.handle_once()
    assert transport.replies[0][1]["reason"] == "unknown_action"
    assert [
        record.levelno
        for record in caplog.records
        if record.getMessage() == "command_failed"
    ] == [logging.WARNING]


async def test_reply_serialization_failure_sends_error_envelope(
    driver: Any,
) -> None:
    """验证成功应答序列化失败时仍发送错误信封。

    Args: driver。
    """

    class _FailingOkTransport(FakeTransport):
        """在发送成功应答时触发异常的测试传输桩。"""

        async def reply(
            self, request_id: str, payload: Any, *, ttl_s: int
        ) -> None:
            """对成功状态抛出值错误，其余状态委托父类发送。

            Args: request_id, payload, ttl_s。
            """
            if payload.get("status") == STATUS_OK:
                raise ValueError("unserializable reply")
            await super().reply(request_id, payload, ttl_s=ttl_s)

    transport = _FailingOkTransport([_request(ACTION_READ, point_codes=["p1"])])
    consumer = _consumer(transport, {SOURCE_ID: FakeSession(driver)})
    assert await consumer.handle_once() is True
    assert len(transport.replies) == 1
    assert transport.replies[0][1]["status"] == STATUS_ERROR
    assert transport.replies[0][1]["detail"] == "ValueError"

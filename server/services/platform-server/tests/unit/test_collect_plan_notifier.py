"""计划变更广播器的消息内容、链路上下文与发布失败容错契约测试。"""

from lib.errors import DependencyUnavailable
from platform_server.apps.collect.services.plan_notifier import (
    EVENT_KIND,
    PlanNotifier,
)
from unit.collect_fakes import FakeChannelPublisher

CHANNEL = "collect:plan:changed"  # 测试广播频道名


async def test_a_change_reaches_the_channel_with_its_reason() -> None:
    """验证变更通知携带事件类型与变更原因发布到指定频道。"""
    publisher = FakeChannelPublisher()
    notifier = PlanNotifier(publisher=publisher, channel=CHANNEL)
    await notifier.notify(reason="point_changed")
    channel, payload = publisher.published[0]
    assert channel == CHANNEL
    assert payload["kind"] == EVENT_KIND
    assert payload["reason"] == "point_changed"


async def test_the_broadcast_envelope_carries_the_link() -> None:
    """验证广播消息信封携带合法的 traceparent 链路字段。"""
    publisher = FakeChannelPublisher()
    notifier = PlanNotifier(publisher=publisher, channel=CHANNEL)
    await notifier.notify(reason="source_changed")
    traceparent = publisher.published[0][1]["traceparent"]
    assert isinstance(traceparent, str)
    assert traceparent.startswith("00-")
    assert len(traceparent.split("-")) == 4


async def test_a_broken_channel_does_not_fail_the_write() -> None:
    """验证广播通道不可用时不向外抛出异常。"""
    publisher = FakeChannelPublisher(
        failure=DependencyUnavailable("缓存服务暂时不可用")
    )
    notifier = PlanNotifier(publisher=publisher, channel=CHANNEL)
    await notifier.notify(reason="source_changed")
    assert publisher.published == []

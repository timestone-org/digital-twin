"""验证数据源活跃订阅者的过滤与分组契约。"""

import uuid

from platform_server.apps.collect.services.topics import topic_of
from platform_server.apps.collect.services.watchers import (
    SubscriptionWatchers,
    group_by_source,
)
from platform_server.apps.dashboard.services.topics import (
    topic_of as dashboard_topic_of,
)
from unit.publish_fakes import FakeViewerSource, subscription_row

SOURCE_A = uuid.UUID("0199a000-0000-7000-8000-00000000000a")  # 测试数据源 A
SOURCE_B = uuid.UUID("0199a000-0000-7000-8000-00000000000b")  # 测试数据源 B
SUBSCRIPTION_1 = uuid.UUID(  # 测试订阅 ID 1
    "0199b000-0000-7000-8000-000000000001"
)
SUBSCRIPTION_2 = uuid.UUID(  # 测试订阅 ID 2
    "0199b000-0000-7000-8000-000000000002"
)
CONNECTION = uuid.UUID("0199b000-0000-7000-8000-0000000000c1")  # 测试连接 ID


async def test_two_subscriptions_on_one_source_land_in_one_set() -> None:
    """校验同一数据源的多条订阅归入同一个集合。"""
    source = FakeViewerSource(
        rows=[
            subscription_row(topic_of(SOURCE_A), SUBSCRIPTION_1),
            subscription_row(topic_of(SOURCE_A), SUBSCRIPTION_2),
        ]
    )
    active = await SubscriptionWatchers(source=source).active()
    assert active == {SOURCE_A: frozenset({SUBSCRIPTION_1, SUBSCRIPTION_2})}


async def test_each_source_keeps_its_own_subscriptions() -> None:
    """校验不同数据源各自保留独立的订阅集合。"""
    source = FakeViewerSource(
        rows=[
            subscription_row(topic_of(SOURCE_A), SUBSCRIPTION_1),
            subscription_row(topic_of(SOURCE_B), SUBSCRIPTION_2),
        ]
    )
    active = await SubscriptionWatchers(source=source).active()
    assert active == {
        SOURCE_A: frozenset({SUBSCRIPTION_1}),
        SOURCE_B: frozenset({SUBSCRIPTION_2}),
    }


async def test_only_collect_topics_are_asked_for() -> None:
    """校验查询参数仅限定采集主题前缀。"""
    source = FakeViewerSource()
    await SubscriptionWatchers(source=source).active()
    assert source.queries[0][1] == {"topic_prefix": "collect:%"}


def test_a_resubscribe_on_the_same_connection_is_a_new_watcher() -> None:
    """校验同连接重新订阅后生成不同的订阅集合。"""
    before = group_by_source(
        [
            {
                "topic": topic_of(SOURCE_A),
                "id": SUBSCRIPTION_1,
                "connection_id": CONNECTION,
            }
        ]
    )
    after = group_by_source(
        [
            {
                "topic": topic_of(SOURCE_A),
                "id": SUBSCRIPTION_2,
                "connection_id": CONNECTION,
            }
        ]
    )
    assert before[SOURCE_A] != after[SOURCE_A]


def test_another_publishers_topic_is_dropped() -> None:
    """校验其他发布者的主题行被忽略。"""
    rows = [subscription_row(dashboard_topic_of(SOURCE_A), SUBSCRIPTION_1)]
    assert group_by_source(rows) == {}


def test_a_subscription_that_is_not_a_uuid_is_dropped() -> None:
    """校验非 UUID 订阅行被忽略。"""
    rows = [{"topic": topic_of(SOURCE_A), "id": "不是 UUID"}]
    assert group_by_source(rows) == {}


def test_a_subscription_given_as_text_still_counts() -> None:
    """校验文本形式的合法 UUID 订阅 ID 可被解析。"""
    rows = [{"topic": topic_of(SOURCE_A), "id": str(SUBSCRIPTION_1)}]
    assert group_by_source(rows) == {SOURCE_A: frozenset({SUBSCRIPTION_1})}

"""校验活跃大屏观看者集合从订阅表按主题前缀推导与过滤契约。"""

import uuid

from platform_server.apps.dashboard.services.topics import topic_of
from platform_server.apps.dashboard.services.viewers import (
    SUBSCRIPTION_TABLE,
    ActiveAudience,
    SubscriptionViewers,
    group_audiences,
    group_by_dashboard,
)
from unit.publish_fakes import FakeViewerSource, subscription_row

# 第一张测试大屏 ID
FIRST_DASHBOARD = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a1")
# 第二张测试大屏 ID
SECOND_DASHBOARD = uuid.UUID("0198f0c0-0000-7000-8000-0000000000a2")
# 第一条测试订阅 ID
FIRST_SUBSCRIPTION = uuid.UUID("0198f0c0-0000-7000-8000-0000000000b1")
# 第二条测试订阅 ID
SECOND_SUBSCRIPTION = uuid.UUID("0198f0c0-0000-7000-8000-0000000000b2")
# 第三条测试订阅 ID
THIRD_SUBSCRIPTION = uuid.UUID("0198f0c0-0000-7000-8000-0000000000b3")
# 测试连接 ID
CONNECTION = uuid.UUID("0198f0c0-0000-7000-8000-0000000000c1")


async def test_the_active_set_lists_every_subscription_on_a_dashboard() -> None:
    """验证活跃集合按大屏聚合所有订阅行 ID。"""
    source = FakeViewerSource(
        rows=[
            subscription_row(topic_of(FIRST_DASHBOARD), FIRST_SUBSCRIPTION),
            subscription_row(topic_of(FIRST_DASHBOARD), SECOND_SUBSCRIPTION),
            subscription_row(topic_of(SECOND_DASHBOARD), THIRD_SUBSCRIPTION),
        ]
    )
    active = await SubscriptionViewers(source=source).active()
    assert active == {
        FIRST_DASHBOARD: frozenset({FIRST_SUBSCRIPTION, SECOND_SUBSCRIPTION}),
        SECOND_DASHBOARD: frozenset({THIRD_SUBSCRIPTION}),
    }


async def test_nobody_watching_gives_an_empty_active_set() -> None:
    """验证无订阅记录时返回空活跃集合。"""
    active = await SubscriptionViewers(source=FakeViewerSource()).active()
    assert active == {}


async def test_the_query_reads_only_the_hub_table_with_a_bound_prefix() -> None:
    """验证订阅查询仅访问订阅表并绑定主题前缀参数。"""
    source = FakeViewerSource()
    await SubscriptionViewers(source=source).active()
    sql, params = source.queries[0]
    assert SUBSCRIPTION_TABLE in sql
    assert "JOIN" not in sql.upper()
    assert params == {"topic_prefix": "dashboard:%"}


def test_a_resubscribe_on_the_same_connection_is_a_new_audience() -> None:
    """验证同一连接更换订阅行 ID 时会生成不同的观看者集合。"""
    before = group_by_dashboard(
        [
            {
                "topic": topic_of(FIRST_DASHBOARD),
                "id": FIRST_SUBSCRIPTION,
                "connection_id": CONNECTION,
            }
        ]
    )
    after = group_by_dashboard(
        [
            {
                "topic": topic_of(FIRST_DASHBOARD),
                "id": SECOND_SUBSCRIPTION,
                "connection_id": CONNECTION,
            }
        ]
    )
    assert before[FIRST_DASHBOARD] != after[FIRST_DASHBOARD]


def test_another_publishers_topics_are_not_counted_as_viewers() -> None:
    """验证非大屏域主题记录不会被计入活跃观看者。"""
    rows = [
        subscription_row(f"opcua:{uuid.uuid4()}", FIRST_SUBSCRIPTION),
        subscription_row(topic_of(FIRST_DASHBOARD), SECOND_SUBSCRIPTION),
    ]
    assert group_by_dashboard(rows) == {
        FIRST_DASHBOARD: frozenset({SECOND_SUBSCRIPTION})
    }


def test_a_subscription_identifier_given_as_text_is_still_a_viewer() -> None:
    """验证字符串形式的订阅 ID 也能被正确解析。"""
    rows = [
        {
            "topic": topic_of(FIRST_DASHBOARD),
            "id": str(FIRST_SUBSCRIPTION),
        }
    ]
    assert group_by_dashboard(rows) == {
        FIRST_DASHBOARD: frozenset({FIRST_SUBSCRIPTION})
    }


def test_a_row_whose_identifier_is_not_a_uuid_is_dropped() -> None:
    """验证订阅 ID 非法或缺失的记录会被忽略。"""
    rows = [
        {"topic": topic_of(FIRST_DASHBOARD), "id": "not-a-uuid"},
        {"topic": topic_of(FIRST_DASHBOARD), "id": None},
    ]
    assert group_by_dashboard(rows) == {}


def test_a_row_without_a_topic_is_dropped() -> None:
    """验证缺少主题字段的记录会被忽略。"""
    assert group_by_dashboard([{"id": FIRST_SUBSCRIPTION}]) == {}


async def test_active_audiences_tracks_subscription_to_connection_mapping() -> (
    None
):
    """验证活跃观众查询同时保留订阅标识与有效连接标识映射。"""
    other_conn = uuid.uuid4()
    source = FakeViewerSource(
        rows=[
            {
                "topic": topic_of(FIRST_DASHBOARD),
                "id": FIRST_SUBSCRIPTION,
                "connection_id": str(CONNECTION),
            },
            {
                "topic": topic_of(FIRST_DASHBOARD),
                "id": SECOND_SUBSCRIPTION,
                "connection_id": other_conn,
            },
            {
                "topic": topic_of(SECOND_DASHBOARD),
                "id": THIRD_SUBSCRIPTION,
                "connection_id": "invalid-uuid",
            },
        ]
    )
    audiences = await SubscriptionViewers(source=source).active_audiences()
    assert audiences == {
        FIRST_DASHBOARD: ActiveAudience(
            subscriptions=frozenset({FIRST_SUBSCRIPTION, SECOND_SUBSCRIPTION}),
            connections={
                FIRST_SUBSCRIPTION: CONNECTION,
                SECOND_SUBSCRIPTION: other_conn,
            },
        ),
        SECOND_DASHBOARD: ActiveAudience(
            subscriptions=frozenset({THIRD_SUBSCRIPTION}),
            connections={},
        ),
    }
    assert group_audiences([{"topic": "other:1", "id": "x"}]) == {}

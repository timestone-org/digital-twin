"""验证采集主题的命名、解析、权限码与发布者隔离契约。"""

import uuid

from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.apps.collect.services.topics import (
    PUBLISHER_NAME,
    TOPIC_REQUIRED_CODE,
    source_id_of,
    topic_of,
)
from platform_server.apps.dashboard.services.topics import (
    PUBLISHER_NAME as DASHBOARD_PUBLISHER,
)
from platform_server.apps.dashboard.services.topics import (
    topic_of as dashboard_topic_of,
)

SOURCE_ID = uuid.UUID("0199a000-0000-7000-8000-000000000001")  # 测试数据源 ID


def test_the_topic_carries_the_source_id() -> None:
    """校验生成的主题名包含数据源 ID。"""
    assert topic_of(SOURCE_ID) == f"collect:{SOURCE_ID}"


def test_a_topic_round_trips_back_to_its_source() -> None:
    """校验主题名可无损解析回原数据源 ID。"""
    assert source_id_of(topic_of(SOURCE_ID)) == SOURCE_ID


def test_another_publishers_topic_is_not_ours() -> None:
    """校验其他发布者的主题返回为空。"""
    assert source_id_of(dashboard_topic_of(SOURCE_ID)) is None


def test_a_topic_without_a_separator_is_not_ours() -> None:
    """校验缺少分隔符的主题返回为空。"""
    assert source_id_of("collect") is None


def test_a_malformed_identifier_is_refused_quietly() -> None:
    """校验非法 UUID 标识返回为空。"""
    assert source_id_of("collect:not-a-uuid") is None


def test_subscribing_needs_the_same_code_as_viewing_the_config() -> None:
    """校验主题订阅权限码与采集查看权限码一致。"""
    assert TOPIC_REQUIRED_CODE == COLLECT_VIEW


def test_the_two_lanes_reconcile_under_different_publisher_names() -> None:
    """校验采集与大屏使用不同的发布者名称。"""
    assert PUBLISHER_NAME != DASHBOARD_PUBLISHER

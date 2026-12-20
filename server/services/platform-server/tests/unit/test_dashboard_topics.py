"""校验大屏主题名的生成、解析、无效输入过滤与权限标识契约。"""

import uuid

from platform_server.apps.dashboard.catalog import DASHBOARD_VIEW
from platform_server.apps.dashboard.services.topics import (
    PUBLISHER_NAME,
    TOPIC_REQUIRED_CODE,
    dashboard_id_of,
    topic_of,
)


def test_the_topic_is_the_domain_and_the_dashboard_id() -> None:
    """验证大屏主题名按域前缀与大屏 ID 拼接。"""
    dashboard_id = uuid.UUID("0198f0c0-0000-7000-8000-0000000000aa")
    assert topic_of(dashboard_id) == (
        "dashboard:0198f0c0-0000-7000-8000-0000000000aa"
    )


def test_a_topic_parses_back_to_the_dashboard_it_names() -> None:
    """验证合法主题名可解析回对应大屏 ID。"""
    dashboard_id = uuid.uuid4()
    assert dashboard_id_of(topic_of(dashboard_id)) == dashboard_id


def test_another_publishers_topic_is_not_read_as_a_dashboard() -> None:
    """验证非大屏域主题解析返回 None。"""
    assert dashboard_id_of(f"opcua:{uuid.uuid4()}") is None


def test_a_topic_without_a_separator_is_not_read_as_a_dashboard() -> None:
    """验证缺少分隔符的主题解析返回 None。"""
    assert dashboard_id_of("dashboard") is None


def test_a_topic_whose_identifier_is_not_a_uuid_is_rejected() -> None:
    """验证标识非合法 UUID 的主题解析返回 None。"""
    assert dashboard_id_of("dashboard:not-a-uuid") is None


def test_subscribing_requires_the_same_code_as_viewing() -> None:
    """验证订阅主题所需权限码与大屏查看权限码一致。"""
    assert TOPIC_REQUIRED_CODE == DASHBOARD_VIEW


def test_the_publisher_name_is_the_deployment_unit_that_pushes() -> None:
    """验证发布方名称常量与约定标识一致。"""
    assert PUBLISHER_NAME == "platform-publisher"

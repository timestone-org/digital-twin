"""校验项目自定义主题在 JSONB 数组中的读写、替换、顺序与查找契约。"""

import uuid

import pytest

from lib.utils.ids import uuid7
from platform_server.apps.dashboard.errors import ThemeNotFound
from platform_server.apps.dashboard.models import DashboardProject
from platform_server.apps.dashboard.schemas.theme import ThemeOut
from platform_server.apps.dashboard.services.theme_service import (
    decode_themes,
    index_of,
    store_themes,
)

TOKENS = {"surface": {"base": "#0b1220"}}  # 测试主题令牌


def theme(name: str = "夜航") -> ThemeOut:
    """构造测试用主题对象。

    Args: name。
    """
    return ThemeOut(id=uuid7(), name=name, mode="dark", tokens=TOKENS)


def project() -> DashboardProject:
    """构造不含自定义主题的测试项目对象。"""
    return DashboardProject(
        name="一期",
        description=None,
        theme_json={},
        brand_json={},
        custom_themes_json=[],
    )


def test_a_theme_survives_the_round_trip_through_jsonb() -> None:
    """验证主题写入 JSONB 数组后可原样解码还原。"""
    stored = project()
    original = theme()
    store_themes(stored, [original])
    assert decode_themes(stored.custom_themes_json) == [original]


def test_the_identifier_is_written_as_a_string() -> None:
    """验证写入 JSONB 的主题 ID 以字符串形式保存。"""
    stored = project()
    original = theme()
    store_themes(stored, [original])
    assert stored.custom_themes_json[0]["id"] == str(original.id)


def test_writing_back_replaces_the_whole_list_object() -> None:
    """验证写入主题时会整体替换列表对象。"""
    stored = project()
    before = stored.custom_themes_json
    store_themes(stored, [theme()])
    assert stored.custom_themes_json is not before


def test_an_empty_project_decodes_to_no_themes() -> None:
    """验证空主题数组解码为空列表。"""
    assert decode_themes(project().custom_themes_json) == []


def test_the_stored_order_is_the_order_read_back() -> None:
    """验证解码结果保持主题存入时的顺序。"""
    stored = project()
    ordered = [theme("甲"), theme("乙"), theme("丙")]
    store_themes(stored, ordered)
    names = [item.name for item in decode_themes(stored.custom_themes_json)]
    assert names == ["甲", "乙", "丙"]


def test_a_theme_is_found_by_its_identifier() -> None:
    """验证按 ID 可定位主题在列表中的索引。"""
    themes = [theme("甲"), theme("乙")]
    assert index_of(themes, themes[1].id) == 1


def test_an_absent_theme_is_reported_as_not_found() -> None:
    """验证查找不存在的主题 ID 时抛出未找到异常。"""
    with pytest.raises(ThemeNotFound):
        index_of([theme()], uuid.UUID(int=0))


def test_the_absent_theme_maps_to_not_found_status() -> None:
    """验证主题未找到异常映射为 HTTP 404 状态码。"""
    assert ThemeNotFound.http_status == 404

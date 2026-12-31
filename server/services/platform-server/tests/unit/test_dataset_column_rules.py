"""验证点位汇总列点位标识绑定的格式校验规则。"""

import pytest

from lib.errors.base import FieldError
from platform_server.apps.dataset.errors import DatasetColumnInvalid
from platform_server.apps.dataset.protocols import ColumnSource
from platform_server.apps.dataset.services.column_rules import (
    check_point_binding,
)

SOURCE_ID = "0192f0c0-0000-7000-8000-00000000abcd"  # 测试数据源标识
GOOD_KEY = f"{SOURCE_ID}:outlet_temp"  # 合法点位标识示例


def assert_accepted(*, source: ColumnSource, node_key: str | None) -> None:
    """断言列来源与点位标识组合通过绑定校验。Args: source, node_key。"""
    check_point_binding(source=source, node_key=node_key)


def test_a_manual_column_needs_no_node_key() -> None:
    """验证人工列无需绑定点位标识。"""
    assert_accepted(source="manual", node_key=None)


def test_a_formula_column_needs_no_node_key() -> None:
    """验证公式列无需绑定点位标识。"""
    assert_accepted(source="formula", node_key=None)


def test_a_point_column_with_a_well_shaped_key_passes() -> None:
    """验证格式合法的点位列绑定通过校验。"""
    assert_accepted(source="point", node_key=GOOD_KEY)


def test_a_point_column_binding_an_unknown_point_still_passes() -> None:
    """验证格式合法但未知的点位标识仍可通过校验。"""
    assert_accepted(
        source="point",
        node_key="0192f0c0-0000-7000-8000-0000000000ff:never_created",
    )


def test_a_point_column_without_a_node_key_is_rejected() -> None:
    """验证缺少点位标识的点位列被拒绝并指向对应字段。"""
    with pytest.raises(DatasetColumnInvalid) as raised:
        check_point_binding(source="point", node_key=None)

    assert _fields(raised.value) == ["node_key"]


def test_a_point_column_with_a_malformed_node_key_is_rejected() -> None:
    """验证格式非法的点位标识被拒绝并指向对应字段。"""
    with pytest.raises(DatasetColumnInvalid) as raised:
        check_point_binding(source="point", node_key="没有冒号")

    assert _fields(raised.value) == ["node_key"]


def _fields(error: DatasetColumnInvalid) -> list[str]:
    """提取校验异常中的报错字段名列表。Args: error。"""
    details: tuple[FieldError, ...] = error.details
    return [item.field for item in details]

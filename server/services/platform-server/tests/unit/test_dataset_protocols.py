"""验证台账枚举闭合集合、收窄器与字面量渲染契约。"""

from collections.abc import Callable

import pytest

from platform_server.apps.dataset import protocols

Narrower = Callable[[str], str]

CLOSED_SETS: tuple[tuple[str, ...], ...] = (  # 五组闭合枚举集合
    protocols.COLLECT_MODES,
    protocols.COLUMN_SOURCES,
    protocols.COLUMN_TYPES,
    protocols.AGG_FUNCS,
    protocols.RECORD_SOURCES,
)
NARROWERS: tuple[tuple[Narrower, tuple[str, ...]], ...] = (  # 收窄器与集合映射
    (protocols.as_collect_mode, protocols.COLLECT_MODES),
    (protocols.as_column_source, protocols.COLUMN_SOURCES),
    (protocols.as_column_type, protocols.COLUMN_TYPES),
    (protocols.as_agg_func, protocols.AGG_FUNCS),
    (protocols.as_record_source, protocols.RECORD_SOURCES),
)


@pytest.mark.parametrize("values", CLOSED_SETS)
def test_every_closed_set_is_sorted_and_unique(values: tuple[str, ...]) -> None:
    """验证各闭合取值集合均已排序且无重复。Args: values。"""
    assert list(values) == sorted(set(values))


@pytest.mark.parametrize(("narrow", "values"), NARROWERS)
def test_every_narrower_accepts_every_member_of_its_set(
    narrow: Narrower, values: tuple[str, ...]
) -> None:
    """验证收窄器接受对应集合内的全部成员。Args: narrow, values。"""
    assert [narrow(value) for value in values] == list(values)


@pytest.mark.parametrize(("narrow", "values"), NARROWERS)
def test_every_narrower_rejects_a_value_outside_its_set(
    narrow: Narrower, values: tuple[str, ...]
) -> None:
    """验证收窄器拒绝集合外取值。Args: narrow, values。"""
    assert "不在集合里" not in values
    with pytest.raises(protocols.UnknownLiteral):
        narrow("不在集合里")


def test_the_aggregation_whitelist_holds_exactly_eight_functions() -> None:
    """验证聚合函数白名单包含八项标准函数。"""
    assert protocols.AGG_FUNCS == (
        "avg",
        "count",
        "delta",
        "first",
        "last",
        "max",
        "min",
        "sum",
    )


def test_the_middle_column_source_is_point_not_a_protocol_name() -> None:
    """验证点位列来源使用通用标识而非协议名。"""
    assert "point" in protocols.COLUMN_SOURCES
    assert "opcua" not in protocols.COLUMN_SOURCES


def test_sql_values_renders_a_quoted_literal_list() -> None:
    """验证 SQL 字面量列表按引号逗号格式渲染。"""
    assert protocols.sql_values(("a", "b")) == "'a', 'b'"

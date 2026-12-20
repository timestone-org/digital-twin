"""验证点位键的组合、切分口径及非法输入拒绝行为。"""

import uuid

import pytest

from timeseries.node_key import (
    InvalidNodeKey,
    compose_node_key,
    split_node_key,
)

SOURCE_TEXT = "0198f2c0-8e00-7a1e-9c3b-2d4f6a8b0c1e"  # 数据源标识文本
SOURCE_ID = uuid.UUID(SOURCE_TEXT)  # 数据源标识


def test_compose_joins_source_id_and_point_code_with_a_colon() -> None:
    """验证组合函数用冒号连接数据源标识和点位编码。"""
    assert (
        compose_node_key(SOURCE_ID, "outlet_temp")
        == "0198f2c0-8e00-7a1e-9c3b-2d4f6a8b0c1e:outlet_temp"
    )


def test_compose_keeps_a_point_code_that_contains_colons() -> None:
    """验证组合函数完整保留点位编码中的冒号。"""
    assert (
        compose_node_key(SOURCE_ID, "ns=2;s=Temp1:raw")
        == "0198f2c0-8e00-7a1e-9c3b-2d4f6a8b0c1e:ns=2;s=Temp1:raw"
    )


def test_compose_refuses_an_empty_point_code() -> None:
    """验证组合函数拒绝空的点位编码。"""
    with pytest.raises(InvalidNodeKey):
        compose_node_key(SOURCE_ID, "")


def test_split_yields_the_source_id_and_the_point_code() -> None:
    """验证拆分函数正确解析出数据源标识与点位编码。"""
    assert split_node_key(f"{SOURCE_TEXT}:outlet_temp") == (
        SOURCE_ID,
        "outlet_temp",
    )


def test_split_cuts_at_the_first_colon_only() -> None:
    """验证拆分函数仅在首个冒号处切分键。"""
    assert split_node_key(f"{SOURCE_TEXT}:ns=2;s=Temp1:raw") == (
        SOURCE_ID,
        "ns=2;s=Temp1:raw",
    )


def test_split_keeps_a_non_ascii_point_code() -> None:
    """验证拆分函数保留非 ASCII 点位编码。"""
    assert split_node_key(f"{SOURCE_TEXT}:出口温度") == (SOURCE_ID, "出口温度")


def test_split_accepts_an_uppercase_source_id() -> None:
    """验证拆分函数接受大写格式的数据源标识。"""
    assert split_node_key(f"{SOURCE_TEXT.upper()}:outlet_temp") == (
        SOURCE_ID,
        "outlet_temp",
    )


@pytest.mark.parametrize(
    "node_key",
    [
        "",
        "outlet_temp",
        SOURCE_TEXT,
    ],
    ids=["空串", "只有点位编码", "只有数据源"],
)
def test_split_refuses_a_key_without_a_separator(node_key: str) -> None:
    """验证拆分函数拒绝不含分隔符的输入。

    Args: node_key。
    """
    with pytest.raises(InvalidNodeKey):
        split_node_key(node_key)


def test_split_refuses_an_empty_point_code() -> None:
    """验证拆分函数拒绝点位编码为空的输入。"""
    with pytest.raises(InvalidNodeKey):
        split_node_key(f"{SOURCE_TEXT}:")


@pytest.mark.parametrize(
    "node_key",
    [
        "not-a-uuid:outlet_temp",
        ":outlet_temp",
        f"urn:uuid:{SOURCE_TEXT}:outlet_temp",
    ],
    ids=["不是 UUID", "数据源为空", "urn 前缀"],
)
def test_split_refuses_a_malformed_source_id(node_key: str) -> None:
    """验证拆分函数拒绝格式非法的数据源标识。

    Args: node_key。
    """
    with pytest.raises(InvalidNodeKey):
        split_node_key(node_key)


def test_invalid_node_key_is_a_value_error_for_callers() -> None:
    """验证非法点位键异常继承自 ValueError。"""
    assert issubclass(InvalidNodeKey, ValueError)

"""台账取数类型转换拒绝非有限数值测试。"""

import pytest

from platform_server.apps.dataset.services import ColumnSpec
from platform_server.apps.modeling.services.frame_source import (
    _as_number,
    _coerce,
)


@pytest.mark.parametrize("raw", ["NaN", "nan", "inf", "-Infinity", 10**400])
def test_non_finite_values_count_as_failed(raw: object) -> None:
    """验证非有限数值或溢出整数被判定为转换失败。Args: raw。"""
    assert _as_number(raw) == (None, True)


@pytest.mark.parametrize(
    ("raw", "expected"), [("1.5", 1.5), (2, 2.0), (True, 1.0)]
)
def test_finite_values_pass(raw: object, expected: float) -> None:
    """验证有限数值、数字字符串及布尔值正常转为浮点数。Args: raw, expected。"""
    assert _as_number(raw) == (expected, False)


@pytest.mark.parametrize("raw", [float("nan"), float("inf"), -float("inf")])
def test_non_finite_numbers_cannot_become_true(raw: float) -> None:
    """验证布尔列转换拒绝非有限浮点数。Args: raw。"""
    column = ColumnSpec("running", "是否运行", "bool", "")
    assert _coerce(raw, column) == (None, True)

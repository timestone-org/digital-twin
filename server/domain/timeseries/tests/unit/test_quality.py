"""验证点位质量等级定义、归一化与异常兜底契约。"""

import pytest

from timeseries.quality import (
    FALLBACK_QUALITY,
    QUALITIES,
    normalize_quality,
)


def test_the_three_grades_are_lowercase_and_ordered() -> None:
    """验证三档质量等级为小写并按约定顺序排列。"""
    assert QUALITIES == ("good", "uncertain", "bad")


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("good", "good"),
        ("uncertain", "uncertain"),
        ("bad", "bad"),
        ("GOOD", "good"),
        ("  Uncertain ", "uncertain"),
    ],
    ids=["好", "存疑", "坏", "大写", "带空白"],
)
def test_normalize_accepts_the_three_grades_case_insensitively(
    value: str, expected: str
) -> None:
    """验证归一化忽略大小写与首尾空白并接受三档等级。

    Args: value, expected。
    """
    assert normalize_quality(value) == expected


@pytest.mark.parametrize(
    "value",
    ["", "ok", "GOOD_ENOUGH", "好", None, 0, 1, True, ["good"]],
    ids=[
        "空串",
        "近义词",
        "带后缀",
        "中文",
        "空值",
        "零",
        "一",
        "布尔",
        "数组",
    ],
)
def test_normalize_falls_back_to_bad_for_anything_unrecognised(
    value: object,
) -> None:
    """验证无法识别的输入一律兜底为 bad 等级。

    Args: value。
    """
    assert normalize_quality(value) == "bad"


def test_the_fallback_grade_is_one_of_the_three() -> None:
    """验证兜底质量等级属于合法的三档等级之一。"""
    assert FALLBACK_QUALITY in QUALITIES

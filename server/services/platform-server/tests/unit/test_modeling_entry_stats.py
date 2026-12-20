"""入口列训练期统计保留与缺失值不置零测试。"""

from platform_server.apps.modeling.services.entry_contract import _entry_column
from platform_server.apps.modeling.services.open_model_service import (
    _is_outside,
)


def test_a_column_without_stats_freezes_no_range() -> None:
    """验证无统计摘要的入口列不冻结数值范围。"""
    column = _entry_column("温度", {})
    assert column.stats == {}
    assert not _is_outside(5.0, dict(column.stats))


def test_an_all_null_column_keeps_only_the_stats_it_has() -> None:
    """验证全空列仅保留实际存在的统计项。"""
    column = _entry_column(
        "温度", {"温度": {"min": None, "max": None, "null_ratio": 1.0}}
    )
    assert column.stats == {"null_ratio": 1.0}


def test_real_stats_are_kept() -> None:
    """验证已有统计项会被完整保留并参与区间判定。"""
    column = _entry_column(
        "温度", {"温度": {"min": 1, "max": 9.5, "p50": 4.0, "null_ratio": 0}}
    )
    assert column.stats == {
        "min": 1.0,
        "max": 9.5,
        "p50": 4.0,
        "null_ratio": 0.0,
    }
    assert _is_outside(10.0, dict(column.stats))

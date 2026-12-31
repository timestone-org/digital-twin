"""入口列训练期统计保留与缺失值不置零测试。"""

from types import SimpleNamespace
from typing import Any, cast

import pytest

from platform_server.apps.modeling.services import open_model_service
from platform_server.apps.modeling.services.entry_contract import _entry_column


def test_a_column_without_stats_freezes_no_range() -> None:
    """验证无统计摘要的入口列不冻结数值范围。"""
    column = _entry_column("温度", {})
    assert column.stats == {}
    version = cast("Any", SimpleNamespace(signature_json={"inputs": []}))
    warnings_of = (
        open_model_service._warnings_of
    )  # pyright: ignore[reportPrivateUsage]
    assert (
        warnings_of(
            [{"温度": 5.0}],
            version,
            [{"key": "温度", "training_stats": dict(column.stats)}],
        )
        == []
    )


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
    version = cast("Any", SimpleNamespace(signature_json={"inputs": []}))
    entry: list[dict[str, object]] = [
        {"key": "温度", "training_stats": dict(column.stats)}
    ]
    warnings_of = (
        open_model_service._warnings_of
    )  # pyright: ignore[reportPrivateUsage]
    assert warnings_of([{"温度": 5.0}], version, entry) == []
    found = warnings_of([{"温度": 10.0}], version, entry)
    assert len(found) == 1
    assert (found[0].row, found[0].column, found[0].kind) == (
        0,
        "温度",
        open_model_service.OUT_OF_RANGE,
    )


def test_warnings_of_hoists_bounds_and_handles_empty_or_mixed_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证区间告警提前提取边界并在多行输入下仅解析一次入口签名。

    Args: monkeypatch。
    """
    entry_calls = 0
    original_entry_of = open_model_service.entry_of

    def counting_entry_of(version: Any) -> list[dict[str, object]]:
        """记录签名入口解析次数。Args: version。"""
        nonlocal entry_calls
        entry_calls += 1
        return original_entry_of(version)

    monkeypatch.setattr(open_model_service, "entry_of", counting_entry_of)
    warnings_of = (
        open_model_service._warnings_of
    )  # pyright: ignore[reportPrivateUsage]
    empty_version = cast(
        "Any", SimpleNamespace(signature_json={"inputs": [{"key": "温度"}]})
    )
    assert warnings_of([{"温度": 100.0}], empty_version) == []
    assert entry_calls == 1

    bounded_entry: list[dict[str, object]] = [
        {"key": "温度", "training_stats": {"min": 10, "max": 20}},
        {"key": "开关", "training_stats": {"min": False, "max": True}},
    ]
    found = warnings_of(
        [
            {"温度": 15.0, "开关": True},
            {"温度": 25.0, "开关": False},
            {"温度": True, "开关": 5},
        ],
        empty_version,
        bounded_entry,
    )
    assert entry_calls == 1
    assert len(found) == 1
    assert found[0].row == 1
    assert found[0].column == "温度"

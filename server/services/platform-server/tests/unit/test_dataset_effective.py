"""验证台账记录原值、人工修正值与公式计算值的合并取值规则。"""

import uuid
from datetime import UTC, datetime
from typing import Any

from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.services.effective import (
    apply_overrides,
    effective_merged,
    effective_values,
    to_snapshot,
)

MOMENT = datetime(2026, 8, 23, 10, 0, tzinfo=UTC)  # 基准测试时刻


def make_record(**overrides: Any) -> DatasetRecord:
    """构造最小可用台账记录对象。Args: overrides。"""
    fields: dict[str, Any] = {
        "table_id": uuid.uuid4(),
        "ts": MOMENT,
        "row_id": uuid.uuid4(),
        "values_json": {},
        "source": "manual",
    }
    fields.update(overrides)
    return DatasetRecord(**fields)


def test_a_correction_wins_over_the_collected_value() -> None:
    """验证人工修正值优先于原始采集值。"""
    record = make_record(
        values_json={"温度": 20.0}, overrides_json={"温度": {"v": 25.0}}
    )

    assert effective_values(record) == {"温度": 25.0}


def test_the_collected_value_is_kept_untouched_underneath() -> None:
    """验证计算有效值不会修改原始值字段。"""
    record = make_record(
        values_json={"温度": 20.0}, overrides_json={"温度": {"v": 25.0}}
    )

    effective_values(record)

    assert record.values_json == {"温度": 20.0}


def test_a_correction_of_zero_still_wins() -> None:
    """验证数值零的人工修正仍优先于原始值。"""
    record = make_record(
        values_json={"产量": 12.0}, overrides_json={"产量": {"v": 0}}
    )

    assert effective_values(record) == {"产量": 0}


def test_a_half_written_correction_falls_back_to_the_original() -> None:
    """验证缺少值字段的修正条目会回落到原始值。"""
    record = make_record(
        values_json={"温度": 20.0}, overrides_json={"温度": {"by": "甲"}}
    )

    assert effective_values(record) == {"温度": 20.0}


def test_formula_results_override_the_original_even_when_empty() -> None:
    """验证公式计算结果即使为空也覆盖原始值。"""
    record = make_record(
        values_json={"能耗": 99.0}, computed_json={"能耗": None}
    )

    assert effective_merged(record) == {"能耗": None}


def test_a_snapshot_reads_the_same_values_the_row_does() -> None:
    """验证行快照与有效值合并口径保持一致。"""
    record = make_record(
        values_json={"温度": 20.0},
        overrides_json={"温度": {"v": 25.0}},
        computed_json={"体感": 27.0},
    )

    snapshot = to_snapshot(record)

    assert snapshot.ts == MOMENT
    assert snapshot.values == {"温度": 25.0, "体感": 27.0}


def test_a_corrupt_overrides_blob_is_treated_as_no_correction() -> None:
    """验证修正数据为空对象时返回原始值字典。"""
    assert apply_overrides({"温度": 20.0}, None) == {"温度": 20.0}

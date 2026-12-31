"""验证台账记录出参转换对异常字段的容错契约。"""

import uuid
from datetime import UTC, datetime
from typing import Any

from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.services.presenters import to_record_out

MOMENT = datetime(2026, 8, 23, 10, 0, tzinfo=UTC)  # 示例记录时刻
TRACE_AT = "2026-08-23T10:05:00.000Z"  # 示例修正时刻


def make_record(**overrides: Any) -> DatasetRecord:
    """构造测试用台账记录实例。Args: overrides。"""
    fields: dict[str, Any] = {
        "table_id": uuid.uuid4(),
        "ts": MOMENT,
        "row_id": uuid.uuid4(),
        "values_json": {"温度": 20.0},
        "source": "manual",
        "created_at": MOMENT,
        "updated_at": MOMENT,
    }
    fields.update(overrides)
    return DatasetRecord(**fields)


def test_a_complete_trace_is_handed_out_as_is() -> None:
    """验证完整修正痕迹原样输出。"""
    record = make_record(
        overrides_json={
            "温度": {
                "v": 25.0,
                "by": "u-1",
                "by_name": "张三",
                "at": TRACE_AT,
                "reason": "仪表故障",
            }
        }
    )

    out = to_record_out(record)

    assert out.overrides is not None
    assert out.overrides["温度"].value == 25.0
    assert out.overrides["温度"].reason == "仪表故障"


def test_a_trace_without_a_timestamp_is_dropped_not_raised() -> None:
    """验证缺少时间戳的修正条目被丢弃且不抛错。"""
    record = make_record(overrides_json={"温度": {"v": 25.0}})

    assert to_record_out(record).overrides is None


def test_a_trace_that_is_not_an_object_is_dropped() -> None:
    """验证非对象形态的修正条目被丢弃。"""
    record = make_record(overrides_json={"温度": "25"})

    assert to_record_out(record).overrides is None


def test_a_migrated_trace_without_an_author_still_shows_up() -> None:
    """验证缺少操作人信息的历史修正痕迹仍被保留。"""
    record = make_record(overrides_json={"温度": {"v": 25.0, "at": TRACE_AT}})

    out = to_record_out(record)

    assert out.overrides is not None
    assert out.overrides["温度"].by_name is None


def test_a_row_without_corrections_gives_null_not_an_empty_object() -> None:
    """验证无修正记录的行输出空值而非空对象。"""
    assert to_record_out(make_record()).overrides is None


def test_sample_counts_keep_only_the_entries_that_read_as_integers() -> None:
    """验证样本数字段仅保留合法整数条目。"""
    record = make_record(samples_json={"温度": 0, "湿度": "多", "风速": True})

    assert to_record_out(record).samples == {"温度": 0}


def test_a_corrupt_samples_blob_is_treated_as_absent() -> None:
    """验证异常形态的样本数据按缺失处理。"""
    record = make_record(samples_json=[1, 2])

    assert to_record_out(record).samples is None


def test_compute_errors_keep_only_the_readable_reasons() -> None:
    """验证计算错误字段仅保留可读的文本原因。"""
    record = make_record(compute_error={"能耗": "类型不匹配", "产量": 7})

    assert to_record_out(record).compute_error == {"能耗": "类型不匹配"}

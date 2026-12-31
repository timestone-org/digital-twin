"""表格原始行与汇总口径。"""

from datetime import UTC, datetime

import pytest

from platform_server.apps.dataset.services import ColumnSpec, EffectiveRow
from platform_server.apps.report.schemas.nodes import DataNodeSpec
from platform_server.apps.report.services.source import SourceData
from platform_server.apps.report.services.table import build_table


def test_raw_table_preserves_text_and_duplicate_timestamps():
    """验证原始表格保留文本值与重复时间戳记录。"""
    stamp = datetime(2026, 8, 1, tzinfo=UTC)
    found = SourceData(
        rows=(
            EffectiveRow(ts=stamp, source="manual", values={"value": "正常"}),
            EffectiveRow(ts=stamp, source="manual", values={"value": "停机"}),
        ),
        columns=(
            ColumnSpec(key="value", name="状态", data_type="text", unit=""),
        ),
        is_truncated=False,
    )
    result = build_table(found, DataNodeSpec(keys=["value"]), "UTC")
    assert [row[1] for row in result.rows] == ["正常", "停机"]


@pytest.mark.parametrize(
    ("bucket", "expected_count"),
    [("none", 3), ("hour", 2), ("day", 1), ("month", 1)],
)
def test_buckets_and_visible_summary(bucket, expected_count):
    """验证不同时间分桶粒度下的行数与汇总结果。

    Args: bucket, expected_count。
    """
    found = SourceData(
        rows=tuple(
            EffectiveRow(
                ts=datetime(2026, 8, 1, hour, minute, tzinfo=UTC),
                source="manual",
                values={"value": value},
            )
            for hour, minute, value in [(1, 0, "1"), (1, 30, "3"), (2, 0, "8")]
        ),
        columns=(
            ColumnSpec(key="value", name="数值", data_type="number", unit=""),
        ),
        is_truncated=False,
    )
    spec = DataNodeSpec(
        keys=["value"],
        bucket=bucket,
        agg="sum",
        summary="sum",
        order="desc",
        time_format="date",
    )
    result = build_table(found, spec, "UTC")
    assert len(result.rows) == expected_count + 1
    assert result.rows[-1] == ["合计", "12.00"]


def test_table_truncation_keeps_newest_and_summarizes_only_visible():
    """验证表格截断保留最新记录并仅汇总可见行。"""
    found = SourceData(
        rows=tuple(
            EffectiveRow(
                ts=datetime(2026, 8, day, tzinfo=UTC),
                source="manual",
                values={"value": str(day)},
            )
            for day in (1, 2, 3)
        ),
        columns=(
            ColumnSpec(key="value", name="数值", data_type="number", unit=""),
        ),
        is_truncated=False,
    )
    result = build_table(
        found, DataNodeSpec(keys=["value"], limit=2, summary="sum"), "UTC"
    )
    assert result.is_truncated
    assert result.rows[-1] == ["合计", "5.00"]


def test_unknown_table_column_rejected():
    """验证引用未知表格列会被拒绝。"""
    found = SourceData(rows=(), columns=(), is_truncated=False)
    with pytest.raises(ValueError, match="台账列"):
        build_table(found, DataNodeSpec(keys=["unknown"]), "UTC")


def typed_rows():
    """构造包含文本编码、布尔与数值列的示例源数据。"""
    return SourceData(
        rows=(
            EffectiveRow(
                ts=datetime(2026, 8, 1, tzinfo=UTC),
                source="api:test",
                values={"code": "00123", "ok": True, "amount": "2"},
            ),
        ),
        columns=(
            ColumnSpec("code", "编码", "text", ""),
            ColumnSpec("ok", "正常", "boolean", ""),
            ColumnSpec("amount", "用量", "number", ""),
        ),
        is_truncated=False,
    )


def test_table_does_not_number_format_text_codes_or_booleans():
    """验证表格不对文本编码与布尔列执行数值格式化。"""
    result = build_table(
        typed_rows(), DataNodeSpec(keys=["code", "ok", "amount"]), "UTC"
    )
    assert result.rows[0][1:] == ["00123", "true", "2.00"]


def test_table_summary_does_not_sum_text_codes_or_booleans():
    """验证表格求和汇总不累加文本编码与布尔列。"""
    result = build_table(
        typed_rows(),
        DataNodeSpec(keys=["code", "ok", "amount"], summary="sum"),
        "UTC",
    )
    assert result.rows[-1] == ["合计", "—", "—", "2.00"]


def test_bucket_counts_remain_numeric_for_all_field_types():
    """验证分桶计数对所有字段类型均输出数值结果。"""
    result = build_table(
        typed_rows(),
        DataNodeSpec(keys=["code", "ok", "amount"], bucket="day", agg="count"),
        "UTC",
    )
    assert result.rows[0][1:] == ["1.00", "1.00", "1.00"]


def test_bucket_first_value_preserves_text_and_boolean_types():
    """验证分桶首值聚合保留文本与布尔类型语义。"""
    result = build_table(
        typed_rows(),
        DataNodeSpec(keys=["code", "ok", "amount"], bucket="day", agg="first"),
        "UTC",
    )
    assert result.rows[0][1:] == ["00123", "true", "2.00"]


def test_table_count_summary_remains_numeric_for_text_and_boolean():
    """验证文本与布尔列的计数汇总均输出数值结果。"""
    result = build_table(
        typed_rows(),
        DataNodeSpec(keys=["code", "ok", "amount"], summary="count"),
        "UTC",
    )
    assert result.rows[-1] == ["计数", "1.00", "1.00", "1.00"]

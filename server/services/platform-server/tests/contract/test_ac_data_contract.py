"""验证采样行指标字段与错误码契约。"""

from platform_server.apps.hvac import errors
from platform_server.apps.hvac.datasets import (
    DATASET_RAW_MINUTE,
    OUTDOOR_METRICS,
    find_dataset,
    metric_keys,
)
from platform_server.apps.hvac.schemas import (
    LiveReadingValuesOut,
    PredictReadingsIn,
    RawSampleOut,
)

# 错误类型与预期错误码及状态码映射
EXPECTED_CODES = {
    errors.DatasetNotFound: (41609, 404),
    errors.BindingNotFound: (41610, 404),
    errors.SourceObjectInvalid: (41611, 422),
    errors.SourceObjectShapeMismatch: (41612, 422),
    errors.TimeRangeInvalid: (41613, 422),
    errors.MetricUnknown: (41614, 422),
    errors.CursorInvalid: (41615, 422),
    errors.SourceUnavailable: (51601, 503),
}


def catalog_metrics() -> tuple[str, ...]:
    """获取原始分钟数据集目录中的全部指标键。"""
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    return metric_keys(dataset)


def test_the_sample_row_carries_exactly_the_catalog_metrics() -> None:
    """验证采样行字段与目录指标列表逐一对应。"""
    fields = tuple(RawSampleOut.model_fields)
    assert fields[0] == "ts"
    assert fields[1:] == catalog_metrics()


def test_every_metric_field_accepts_a_null_reading() -> None:
    """验证采样行所有指标字段均允许空值。"""
    keys = catalog_metrics()
    payload: dict[str, object] = {"ts": "2026-08-12T00:00:00Z"}
    payload.update(dict.fromkeys(keys))
    sample = RawSampleOut.model_validate(payload)
    assert [getattr(sample, key) for key in keys] == [None] * len(keys)


def test_the_live_reading_fields_match_the_metrics_fetched_for_them() -> None:
    """验证实时读数字段集与指标集合一致。"""
    metrics = set(catalog_metrics()) | {item.key for item in OUTDOOR_METRICS}
    assert set(LiveReadingValuesOut.model_fields) == metrics
    assert tuple(PredictReadingsIn.model_fields) == (
        "sampled_at",
        "raw_sampled_at",
        "raw_values",
        *LiveReadingValuesOut.model_fields,
    )


def test_each_error_code_matches_the_designed_number_and_status() -> None:
    """验证错误码编号与 HTTP 状态码符合契约定义。"""
    actual = {item: (item.code, item.http_status) for item in EXPECTED_CODES}
    assert actual == EXPECTED_CODES


def test_the_unavailable_source_is_the_only_retryable_one() -> None:
    """验证仅数据源不可用错误标记为可重试。"""
    retryable = {item for item in EXPECTED_CODES if item.is_retryable}
    assert retryable == {errors.SourceUnavailable}

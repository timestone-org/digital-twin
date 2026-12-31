"""验证台账入参时间字段的 UTC 规范化契约。"""

from datetime import UTC, datetime

from platform_server.apps.dataset.schemas import OverrideBulkClearIn


def test_a_naive_moment_is_read_as_utc_at_the_boundary() -> None:
    """验证无时区入参时间按 UTC 解析。"""
    payload = OverrideBulkClearIn.model_validate(
        {"column_keys": ["a"], "since": "2026-01-01T00:00:00"}
    )
    assert payload.since is not None
    assert payload.since == datetime(2026, 1, 1, tzinfo=UTC)
    assert payload.since.tzinfo is UTC


def test_an_offset_moment_is_converted_to_utc() -> None:
    """验证带偏移量的入参时间转换为 UTC。"""
    payload = OverrideBulkClearIn.model_validate(
        {"column_keys": ["a"], "until": "2026-01-01T08:00:00+08:00"}
    )
    assert payload.until is not None
    assert payload.until == datetime(2026, 1, 1, tzinfo=UTC)
    assert payload.until.tzinfo is UTC

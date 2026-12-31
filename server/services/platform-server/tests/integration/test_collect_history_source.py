"""验证归档只读数据源的只读保护、参数绑定与异常错误收敛契约。"""

import logging

import pytest

from platform_server.apps.collect.errors import HistoryUnavailable
from platform_server.apps.collect.services import ReadOnlyHistorySource

pytestmark = pytest.mark.requires_postgres


async def test_a_select_comes_back_mapped_by_column_name(
    history_source: ReadOnlyHistorySource,
) -> None:
    """验证只读查询结果按列名映射返回。

    Args: history_source。
    """
    rows = await history_source.fetch_all("SELECT 1 AS probe", {})
    assert rows == [{"probe": 1}]


async def test_values_travel_as_bound_parameters(
    history_source: ReadOnlyHistorySource,
) -> None:
    """验证查询参数按绑定值安全传递并返回。

    Args: history_source。
    """
    rows = await history_source.fetch_all(
        "SELECT :given AS echoed", {"given": "outlet_temp"}
    )
    assert rows == [{"echoed": "outlet_temp"}]


async def test_the_connection_refuses_to_write(
    history_source: ReadOnlyHistorySource,
) -> None:
    """验证只读连接拒绝执行写操作并抛出不可用异常。

    Args: history_source。
    """
    with pytest.raises(HistoryUnavailable):
        await history_source.fetch_all(
            "CREATE TEMP TABLE should_not_exist (id int)", {}
        )


async def test_a_broken_statement_becomes_a_dependency_error(
    history_source: ReadOnlyHistorySource,
) -> None:
    """验证非法查询语句收敛为可重试的 503 依赖错误。

    Args: history_source。
    """
    with pytest.raises(HistoryUnavailable) as raised:
        await history_source.fetch_all("SELECT FROM nowhere", {})
    assert raised.value.http_status == 503
    assert raised.value.is_retryable is True


async def test_the_log_names_the_driver_error_not_just_the_wrapper(
    history_source: ReadOnlyHistorySource, caplog: pytest.LogCaptureFixture
) -> None:
    """验证驱动层失败日志记录具体错误类型与状态码。

    Args: history_source, caplog。
    """
    with (
        caplog.at_level(logging.ERROR, logger="platform.collect.history"),
        pytest.raises(HistoryUnavailable),
    ):
        await history_source.fetch_all(
            "SELECT :moment > now()", {"moment": "2026-08-01T00:00:00Z"}
        )
    payload = caplog.records[-1].payload  # pyright: ignore[reportAny]
    assert payload["driver_error"] == "DataError"
    assert payload["sqlstate"] == "22000"


async def test_a_failure_with_no_driver_cause_still_logs_cleanly(
    history_source: ReadOnlyHistorySource, caplog: pytest.LogCaptureFixture
) -> None:
    """验证无驱动原因的查询失败日志不伪造驱动错误字段。

    Args: history_source, caplog。
    """
    with (
        caplog.at_level(logging.ERROR, logger="platform.collect.history"),
        pytest.raises(HistoryUnavailable),
    ):
        await history_source.fetch_all("SELECT :missing", {})
    payload = caplog.records[-1].payload  # pyright: ignore[reportAny]
    assert "driver_error" not in payload
    assert payload["error_type"] == "StatementError"

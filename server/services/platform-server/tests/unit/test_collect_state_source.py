"""验证采集运行态只读查询、异常降级与行解码契约。"""

import asyncio
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime

import pytest

from collectwire import STATE_UNKNOWN
from platform_server.apps.collect.errors import HistoryUnavailable
from platform_server.apps.collect.services import state_source
from platform_server.apps.collect.services.state_source import (
    UNKNOWN,
    SourceStateSource,
    decode_rows,
)
from unit.collect_fakes import FakeHistorySource

SOURCE_A = uuid.UUID("0199a000-0000-7000-8000-00000000000a")  # 测试数据源 ID
UPDATED_AT = datetime(2026, 8, 16, 2, 0, tzinfo=UTC)  # 测试更新时间


def state_row(**overrides: object) -> dict[str, object]:
    """构造采集运行态测试行数据。

    Args: overrides。
    """
    row: dict[str, object] = {
        "source_id": SOURCE_A,
        "state": "online",
        "point_count": 12,
        "error_category": None,
        "error_detail": None,
        "leader_instance": "collector-1",
        "updated_at": UPDATED_AT,
    }
    row.update(overrides)
    return row


async def test_an_empty_ask_never_touches_the_database() -> None:
    """校验空查询列表直接返回空字典。"""
    history = FakeHistorySource()
    assert await SourceStateSource(history=history).read([]) == {}


async def test_a_running_source_reads_back_as_online() -> None:
    """校验运行中数据源返回在线状态与点位数。"""
    history = FakeHistorySource(rows=[state_row()])
    found = await SourceStateSource(history=history).read([SOURCE_A])
    assert found[SOURCE_A].state == "online"
    assert found[SOURCE_A].point_count == 12


async def test_a_source_the_collector_never_saw_is_simply_absent() -> None:
    """校验未记录的数据源在结果中缺省。"""
    history = FakeHistorySource(rows=[])
    assert await SourceStateSource(history=history).read([SOURCE_A]) == {}


async def test_an_unreadable_state_degrades_instead_of_failing() -> None:
    """校验历史源不可用时降级为空结果。"""
    history = FakeHistorySource(failure=HistoryUnavailable("库读不了"))
    assert await SourceStateSource(history=history).read([SOURCE_A]) == {}


async def test_a_database_connection_failure_confirms_no_online_sources() -> (
    None
):
    """校验数据库连接失败时返回空在线集合。"""
    history = FakeHistorySource(failure=ConnectionRefusedError())
    assert (
        await SourceStateSource(history=history).online_ids([SOURCE_A])
        == frozenset()
    )


async def test_the_live_status_lookup_cancels_a_slow_database_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """校验在线状态查询超时后取消慢查询并返回空集合。

    Args: monkeypatch。
    """
    finished = asyncio.Event()

    class SlowHistory:
        """模拟挂起的历史查询桩。"""

        async def fetch_all(
            self, sql: str, params: Mapping[str, object]
        ) -> list[dict[str, object]]:
            """挂起直到任务被取消。

            Args: sql, params。
            """
            del sql, params
            try:
                await asyncio.Event().wait()
            finally:
                finished.set()
            return [state_row()]

    monkeypatch.setattr(state_source, "LIVE_STATUS_TIMEOUT_S", 0)
    result = await SourceStateSource(history=SlowHistory()).online_ids(
        [SOURCE_A]
    )
    assert result == frozenset()
    assert finished.is_set()


def test_the_unknown_placeholder_says_it_does_not_know() -> None:
    """校验未知运行态占位值状态为 unknown。"""
    assert UNKNOWN.state == STATE_UNKNOWN


def test_a_state_outside_the_closed_set_shows_as_unknown() -> None:
    """校验非法运行态值归一化为 unknown。"""
    found = decode_rows([state_row(state="燃烧中")])
    assert found[SOURCE_A].state == STATE_UNKNOWN


def test_a_row_without_a_usable_id_is_dropped() -> None:
    """校验缺少合法数据源 ID 的行被丢弃。"""
    assert decode_rows([state_row(source_id="不是 UUID")]) == {}


def test_an_error_is_carried_through_with_its_category() -> None:
    """校验错误分类与详情原样透传。"""
    found = decode_rows(
        [state_row(state="offline", error_category="auth", error_detail="BadX")]
    )
    assert (found[SOURCE_A].error_category, found[SOURCE_A].error_detail) == (
        "auth",
        "BadX",
    )

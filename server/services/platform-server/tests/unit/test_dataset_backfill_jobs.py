"""验证回填任务状态读写、锁定、取消与失败保留行为。"""

import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from lib.testing import InMemoryCache, UnavailableCache
from platform_server.apps.dataset.errors import DatasetBackfillUnreadable
from platform_server.apps.dataset.services.backfill_jobs import (
    KEY_PREFIX,
    STATUS_RUNNING,
    BackfillJobs,
    BackfillJobState,
)

TABLE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000aa")  # 测试台账标识
NOW = datetime(2026, 8, 24, 5, 30, tzinfo=UTC)  # 基准测试时刻


def a_state(**overrides: Any) -> BackfillJobState:
    """构造初始运行中的回填任务状态。Args: overrides。"""
    state = BackfillJobState(
        table_id=str(TABLE_ID),
        table_code="shift_output",
        status=STATUS_RUNNING,
        interval_ms=3_600_000,
        since=NOW,
        until=NOW,
        requested_since=NOW,
        requested_until=NOW,
        is_clamped=False,
        fast_path="raw",
        total_buckets=3,
        started_at=NOW,
        updated_at=NOW,
    )
    for key, value in overrides.items():
        setattr(state, key, value)
    return state


async def test_a_written_state_reads_back_with_utc_strings() -> None:
    """验证写入的任务状态可按 UTC 字符串读回并设置过期时间。"""
    cache = InMemoryCache()
    jobs = BackfillJobs(store=cache)

    await jobs.write(a_state(), at=NOW)

    found = await jobs.read(TABLE_ID)
    assert found is not None
    assert found["table_code"] == "shift_output"
    assert found["since"] == "2026-08-24T05:30:00.000Z"
    assert cache.ttl_s[f"{KEY_PREFIX}{TABLE_ID}"] == jobs.state_ttl_s


async def test_no_job_reads_back_as_none() -> None:
    """验证无回填任务时读取返回空值。"""
    assert await BackfillJobs(store=InMemoryCache()).read(TABLE_ID) is None


async def test_a_corrupt_state_is_reported_not_swallowed() -> None:
    """验证损坏的任务状态内容会抛出不可读异常。"""
    cache = InMemoryCache()
    cache.store[f"{KEY_PREFIX}{TABLE_ID}"] = "{不是 JSON"

    with pytest.raises(DatasetBackfillUnreadable):
        await BackfillJobs(store=cache).read(TABLE_ID)


async def test_a_state_that_is_not_an_object_is_reported_too() -> None:
    """验证非对象结构的任务状态会抛出不可读异常。"""
    cache = InMemoryCache()
    cache.store[f"{KEY_PREFIX}{TABLE_ID}"] = "[1, 2, 3]"

    with pytest.raises(DatasetBackfillUnreadable):
        await BackfillJobs(store=cache).read(TABLE_ID)


async def test_a_second_claim_on_the_same_table_is_refused() -> None:
    """验证同一台账的重复抢锁请求被拒绝。"""
    jobs = BackfillJobs(store=InMemoryCache())

    assert await jobs.claim(TABLE_ID, "first") is True
    assert await jobs.claim(TABLE_ID, "second") is False


async def test_only_the_owner_can_renew_the_lock() -> None:
    """验证仅当前锁持有者可以续约回填锁。"""
    jobs = BackfillJobs(store=InMemoryCache())
    await jobs.claim(TABLE_ID, "first")

    assert await jobs.renew(TABLE_ID, "first") is True
    assert await jobs.renew(TABLE_ID, "second") is False


async def test_releasing_frees_the_lock_but_keeps_the_state() -> None:
    """验证释放锁会清除取消标志但保留任务状态。"""
    cache = InMemoryCache()
    jobs = BackfillJobs(store=cache)
    await jobs.write(a_state(), at=NOW)
    await jobs.claim(TABLE_ID, "first")
    await jobs.request_cancel(TABLE_ID)

    await jobs.release(TABLE_ID, "first")

    assert await jobs.read(TABLE_ID) is not None
    assert await jobs.claim(TABLE_ID, "second") is True
    assert await jobs.is_cancelled(TABLE_ID) is False


async def test_releasing_never_takes_away_a_lock_that_moved_on() -> None:
    """验证非持有者释放锁不会影响接任者的锁和取消标志。"""
    jobs = BackfillJobs(store=InMemoryCache())
    await jobs.claim(TABLE_ID, "next-owner")
    await jobs.request_cancel(TABLE_ID)

    await jobs.release(TABLE_ID, "the-one-that-timed-out")

    assert await jobs.claim(TABLE_ID, "third") is False
    assert await jobs.is_cancelled(TABLE_ID) is True


async def test_a_cancel_flag_is_visible_to_another_reader() -> None:
    """验证写入的取消标志对其他读取实例可见。"""
    cache = InMemoryCache()
    await BackfillJobs(store=cache).request_cancel(TABLE_ID)

    assert await BackfillJobs(store=cache).is_cancelled(TABLE_ID) is True


async def test_an_unreadable_cancel_flag_does_not_stop_the_run() -> None:
    """验证取消标志不可读时默认视为未取消。"""
    assert (
        await BackfillJobs(store=UnavailableCache()).is_cancelled(TABLE_ID)
        is False
    )


async def test_a_quiet_write_reports_the_outage_instead_of_dropping_it(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证静默写入失败时不抛出异常、保留内存进度并记录告警。Args: caplog。"""
    state = a_state()
    later = NOW + timedelta(minutes=1)

    with caplog.at_level(logging.WARNING):
        await BackfillJobs(store=UnavailableCache()).write(
            state, at=later, is_quiet=True
        )

    assert state.updated_at == later
    events = [record.getMessage() for record in caplog.records]
    assert "dataset_backfill_state_write_failed" in events


async def test_a_loud_write_lets_the_outage_through() -> None:
    """验证非静默写入在存储不可用时向上抛出异常。"""
    with pytest.raises(Exception, match="缓存"):
        await BackfillJobs(store=UnavailableCache()).write(a_state(), at=NOW)


def test_failing_a_state_keeps_the_progress_it_had() -> None:
    """验证标记任务失败时保留已完成桶数与写入行数。"""
    state = a_state(done_buckets=2, written_rows=7)

    state.fail("超时", "回填失败：这一批超出了预算")

    assert state.status == "failed"
    assert (state.done_buckets, state.written_rows) == (2, 7)
    assert state.error == "超时"

"""点位索引消费者的关停。"""

import asyncio
from typing import Any, cast

from platform_server.apps.collect.services.point_index_worker import (
    PointIndexWorker,
)


async def test_a_drain_that_runs_out_of_time_does_not_raise() -> None:
    """验证排空超时时不抛出异常以保持关停流程继续。"""
    worker = PointIndexWorker(database=cast(Any, object()), ai=None)

    await asyncio.wait_for(worker.drain(0.01), timeout=2)

    assert worker._idle.is_set() is False


async def test_a_drain_returns_at_once_when_idle() -> None:
    """验证消费者空闲时排空操作立即返回。"""
    worker = PointIndexWorker(database=cast(Any, object()), ai=None)
    worker.stop()
    await worker.run()

    await asyncio.wait_for(worker.drain(5.0), timeout=2)

    assert worker._idle.is_set() is True

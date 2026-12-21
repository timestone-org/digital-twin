"""日增量调度器在入队失败时的重试契约测试。"""

import uuid
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.errors import DependencyUnavailable
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.hvac.services import (
    ac_daily_queue,
    ac_daily_worker,
)
from platform_server.apps.hvac.services.ac_daily_worker import (
    DailyScheduler,
    SchedulerOptions,
)
from platform_server.lease import Lease

ROOM_ID = uuid.UUID("22222222-2222-2222-2222-222222222222")  # 测试房间标识
NOW = datetime(2026, 3, 2, 4, 0, tzinfo=UTC)  # 固定测试当前时刻


@dataclass
class FakeDatabase:
    """提供会话上下文的测试数据库替身。"""

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """返回一个测试会话上下文。"""
        yield cast(AsyncSession, object())


@dataclass
class AlwaysLeader:
    """始终持有领导权的测试租约替身。"""

    async def acquire(self) -> bool:
        """模拟获取租约并始终成功。"""
        return True

    async def renew(self) -> bool:
        """模拟续约租约并始终成功。"""
        return True

    async def release(self) -> None:
        """模拟释放租约。"""
        return None  # noqa: RET501

    async def close(self) -> None:
        """模拟关闭租约资源。"""
        return None  # noqa: RET501


@dataclass
class FlakyPublish:
    """首次投递失败、后续成功并记录业务日期的发布替身。"""

    days: list[date] = field(default_factory=list[date])

    async def __call__(
        self,
        _stream: object,
        *,
        target: StreamGroup,
        messages: Sequence[ac_daily_queue.DailyMessage],
    ) -> list[str]:
        """记录待投递业务日期并在首次调用时模拟失败。

        Args: _stream, target, messages。
        """
        assert target.group == "g"
        self.days.extend(message.business_date for message in messages)
        if len(self.days) == 1:
            raise DependencyUnavailable("队列暂时不可用")
        return [str(day) for day in self.days]


async def test_a_failed_enqueue_is_retried_on_the_next_tick(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证入队失败的业务日期会在下一轮调度中被重新投递。

    Args: monkeypatch。
    """

    async def rooms(_session: object) -> list[uuid.UUID]:
        """返回待调度的测试房间列表。Args: _session。"""
        return [ROOM_ID]

    async def no_shutdown_rooms(_session: object) -> list[uuid.UUID]:
        return []

    publish = FlakyPublish()
    monkeypatch.setattr(ac_daily_worker, "rooms_with_current_batch", rooms)
    monkeypatch.setattr(
        ac_daily_worker,
        "rooms_with_current_shutdown_batch",
        no_shutdown_rooms,
    )
    monkeypatch.setattr(ac_daily_queue, "publish_daily", publish)
    monkeypatch.setattr(ac_daily_worker, "utcnow", lambda: NOW)
    scheduler = DailyScheduler(
        database=cast(Database, FakeDatabase()),
        stream=cast(StreamLike, object()),
        lease=cast(Lease, AlwaysLeader()),
        options=SchedulerOptions(
            target=StreamGroup(stream="s", group="g", consumer="c"),
            interval_s=0.01,
            timezone="Asia/Shanghai",
        ),
    )
    with pytest.raises(DependencyUnavailable):
        await scheduler.tick()
    await scheduler.tick()
    assert publish.days == [date(2026, 3, 1), date(2026, 3, 1)]

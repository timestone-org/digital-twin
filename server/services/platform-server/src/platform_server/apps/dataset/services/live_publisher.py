"""按活跃订阅与脏台账信号向台账主题推送变更事件。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from lib.logging import current_traceparent, get_logger
from platform_server.apps.dataset.crud import table_crud
from platform_server.apps.dataset.services.dirty_feed import DirtyConsumer
from platform_server.apps.dataset.services.frames import (
    build_dataset_change_item,
)
from platform_server.apps.dataset.services.latest_cache import (
    DatasetLatestCache,
)
from platform_server.apps.dataset.services.record_read import (
    LatestByCode,
    read_latest_by_codes,
)
from platform_server.apps.dataset.services.sessions import Sessions
from platform_server.apps.dataset.services.topics import topic_of
from platform_server.apps.dataset.services.watchers import DatasetWatchers
from platform_server.realtime import FramePublisher

_logger = get_logger("platform.dataset.publish")


@dataclass(frozen=True)
class DatasetEventReport:
    """汇总单拍台账变更通知覆盖的台账与推送数量。"""

    tables: int
    items: int


class DatasetLookup(Protocol):
    """按编码批量读取台账最新状态与标识的只读协议。"""

    async def read_by_codes(
        self, codes: Sequence[str]
    ) -> dict[str, LatestByCode]:
        """按台账编码集合批量读取最新状态。Args: codes。"""
        ...

    async def code_map(self) -> dict[str, uuid.UUID]:
        """返回台账编码到标识的映射表。"""
        ...


@dataclass(frozen=True)
class DatabaseDatasetLookup:
    """基于数据库与最新值缓存的台账批量查询实现。"""

    database: Sessions
    latest_cache: DatasetLatestCache | None = None

    async def read_by_codes(
        self, codes: Sequence[str]
    ) -> dict[str, LatestByCode]:
        """按台账编码集合批量读取最新值快照。Args: codes。"""
        async with self.database.session() as session:
            return await read_latest_by_codes(
                session, codes=codes, cache=self.latest_cache
            )

    async def code_map(self) -> dict[str, uuid.UUID]:
        """查询当前全部台账的编码到标识映射。"""
        async with self.database.session() as session:
            return await table_crud.code_to_id(session)


@dataclass
class DatasetEventPublisher:
    """按台账脏信号向有人观看的台账主题推送变更事件。"""

    lookup: DatasetLookup
    watchers: DatasetWatchers
    dirty: DirtyConsumer
    realtime: FramePublisher

    async def publish_once(self) -> DatasetEventReport:
        """执行一拍，向关联脏台账的活跃观看者发送变更通知。"""
        dirty_codes = self.dirty.take("dataset")
        if not dirty_codes:
            return DatasetEventReport(tables=0, items=0)
        watched = await self.watchers.active()
        if not watched:
            return DatasetEventReport(tables=0, items=0)
        latest = await self.lookup.read_by_codes(sorted(dirty_codes))
        traceparent = current_traceparent()
        sent = 0
        for code in sorted(dirty_codes):
            entry = latest.get(code)
            if entry is None or entry.table_id is None:
                continue
            if entry.table_id not in watched:
                continue
            item = build_dataset_change_item(
                code, table_id=entry.table_id, ts=entry.ts
            )
            is_sent = await self.realtime.publish(
                topic=topic_of(entry.table_id),
                items=[item],
                traceparent=traceparent,
            )
            if is_sent:
                sent += 1
            else:
                _logger.warning(
                    "dataset_event_dropped",
                    "台账变更事件推送失败，等待兜底轮次刷新",
                    table_code=code,
                )
        return DatasetEventReport(tables=len(watched), items=sent)

    def forget_all(self) -> None:
        """清空无状态发布器的本地状态占位入口。"""
        return

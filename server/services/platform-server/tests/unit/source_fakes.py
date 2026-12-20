"""提供外部数据源与消息队列的进程内测试替身。"""

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from lib.stream import StreamEntry, StreamGroup
from platform_server.apps.hvac.datasets import (
    DATASET_RAW_MINUTE,
    SOURCE_TIME_COLUMN,
    find_dataset,
    metric_keys,
)


def full_shape() -> dict[str, str]:
    """一个形状齐备的对象：时间列 + 目录里的全部指标列。"""
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    columns = {SOURCE_TIME_COLUMN: "datetime"}
    columns.update(dict.fromkeys(metric_keys(dataset), "float"))
    return columns


def _row_limit(params: Mapping[str, object]) -> int:
    """解析查询参数中的行数上限，未指定或非整数时返回零。

    Args: params。
    """
    limit = params.get("row_limit")
    return limit if isinstance(limit, int) else 0


@dataclass
class FakeAcSource:
    """提供替代外部数据库驱动的进程内数据源替身。"""

    columns: dict[str, dict[str, str]] = field(default_factory=dict)
    shaped_objects: list[str] = field(default_factory=list)
    captions: list[dict[str, object]] = field(default_factory=list)
    extent: list[dict[str, object]] = field(default_factory=list)
    samples: list[dict[str, object]] = field(default_factory=list)
    buckets: list[dict[str, object]] = field(default_factory=list)
    queries: list[tuple[str, dict[str, object]]] = field(default_factory=list)
    failure: Exception | None = None
    #: 每次查询前的附加等待秒数
    delay_s: float = 0.0

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """按查询语句与参数返回预设测试行。

        Args: sql, params。
        """
        self.queries.append((sql, dict(params)))
        if self.delay_s:
            await asyncio.sleep(self.delay_s)
        if self.failure is not None:
            raise self.failure
        if "INFORMATION_SCHEMA.COLUMNS" in sql:
            return [{"object_name": name} for name in self.shaped_objects]
        if "KTInfo" in sql:
            return list(self.captions)
        if "MIN(" in sql:
            return list(self.extent)
        if "events.started_at" in sql:
            return self._event_rows(sql, params)
        if "DATEADD" in sql:
            return list(self.buckets)
        return list(self.samples)[: _row_limit(params)]

    def _event_rows(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """按事件时间窗筛选预设样本行。

        Args: sql, params。
        """
        if "CROSS APPLY" in sql:
            return self._preceding_rows(params)
        return [
            {**row, "started_at": at}
            for at in params.values()
            if isinstance(at, datetime)
            for row in self.samples
            if isinstance(ct := row.get("CT"), datetime)
            and at - timedelta(minutes=30) <= ct < at
        ]

    def _preceding_rows(
        self, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """选取每个事件时刻之前最近的一条样本行。

        Args: params。
        """
        rows: list[dict[str, object]] = []
        for at in params.values():
            if not isinstance(at, datetime):
                continue
            selected = [
                row
                for row in self.samples
                if isinstance(ct := row.get("CT"), datetime)
                and at - timedelta(minutes=1) <= ct < at
            ]
            if selected:
                rows.append({**selected[-1], "started_at": at})
        return rows

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """返回指定对象名的预设列定义。

        Args: object_names。
        """
        if self.failure is not None:
            raise self.failure
        return {
            name: self.columns[name]
            for name in object_names
            if name in self.columns
        }


@dataclass
class InMemoryStream:
    """提供满足流协议的进程内消息流替身。"""

    entries: list[StreamEntry] = field(default_factory=list[StreamEntry])
    pending: list[StreamEntry] = field(default_factory=list[StreamEntry])
    acked: list[str] = field(default_factory=list[str])
    groups: list[str] = field(default_factory=list[str])
    reads: list[tuple[str, int, int]] = field(
        default_factory=list[tuple[str, int, int]]
    )
    claims: list[tuple[str, int, int]] = field(
        default_factory=list[tuple[str, int, int]]
    )
    failure: Exception | None = None
    _serial: int = 0

    async def publish(self, stream: str, fields: Mapping[str, str]) -> str:
        """向指定流追加消息并返回消息标识。

        Args: stream, fields。
        """
        self._serial += 1
        entry_id = f"{stream}:{self._serial}"
        self.entries.append(StreamEntry(entry_id=entry_id, fields=dict(fields)))
        return entry_id

    async def ensure_group(self, target: StreamGroup) -> None:
        """记录待确保存在的消费组名称。

        Args: target。
        """
        self.groups.append(target.group)

    async def read_group(
        self, target: StreamGroup, *, count: int, block_ms: int
    ) -> list[StreamEntry]:
        """按消费组读取消息并移入待确认集合。

        Args: target, count, block_ms。
        """
        self.reads.append((target.group, count, block_ms))
        if self.failure is not None:
            raise self.failure
        taken = self.entries[:count]
        del self.entries[:count]
        self.pending.extend(taken)
        return taken

    async def claim_stale(
        self, target: StreamGroup, *, min_idle_ms: int, count: int
    ) -> list[StreamEntry]:
        """记录超时认领请求并返回空列表。

        Args: target, min_idle_ms, count。
        """
        self.claims.append((target.group, min_idle_ms, count))
        return []

    async def ack(self, target: StreamGroup, entry_id: str) -> None:
        """确认指定消息并从待确认集合移除。

        Args: target, entry_id。
        """
        self.acked.append(f"{target.group}:{entry_id}")
        self.pending = [
            item for item in self.pending if item.entry_id != entry_id
        ]

    async def close(self) -> None:
        """清空流中缓冲的消息。"""
        self.entries.clear()


def empty_stream() -> InMemoryStream:
    """没有请求参数的队列依赖替身。"""
    return InMemoryStream()

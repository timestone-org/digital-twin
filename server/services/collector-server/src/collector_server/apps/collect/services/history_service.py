"""提供采集点位历史记录的批量持久化服务。"""

from collections.abc import Iterator, Mapping, Sequence
from typing import Any

from collector_server.apps.collect.crud.point_history import (
    MAX_INSERT_ROWS,
    PointHistoryCrud,
)
from lib.db import Database


class PointHistoryService:
    """批量写入采集点位历史记录的业务服务。"""

    def __init__(self, *, database: Database, batch_rows: int) -> None:
        """初始化历史记录写入服务。Args: database, batch_rows。"""
        self._database = database
        self._crud = PointHistoryCrud()
        self._batch_rows = min(max(batch_rows, 1), MAX_INSERT_ROWS)

    @property
    def batch_rows(self) -> int:
        """返回单次批量写入实际包含的记录数。"""
        return self._batch_rows

    async def store(self, rows: Sequence[Mapping[str, Any]]) -> int:
        """在事务边界内批量持久化历史记录并返回写入条数。Args: rows。"""
        if not rows:
            return 0
        stored = 0
        async with self._database.session() as session:
            for batch in _batched(rows, self._batch_rows):
                stored += await self._crud.insert_many(session, batch)
        return stored


def _batched(
    rows: Sequence[Mapping[str, Any]], size: int
) -> Iterator[Sequence[Mapping[str, Any]]]:
    """按指定批次大小切分历史记录序列。Args: rows, size。"""
    for start in range(0, len(rows), size):
        yield rows[start : start + size]

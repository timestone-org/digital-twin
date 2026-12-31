"""历史归档宽表数据访问层，事务由调用方管理。"""

from collections.abc import Mapping, Sequence
from typing import Any, cast

from sqlalchemy import CursorResult
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from collector_server.apps.collect.models.point_history import PointHistory
from timeseries import HISTORY_COLUMNS, PRIMARY_KEY_COLUMNS

ASYNCPG_MAX_BIND_PARAMS = 32767  # 单条语句最大绑定参数数
# 单批最大插入行数
MAX_INSERT_ROWS = ASYNCPG_MAX_BIND_PARAMS // len(HISTORY_COLUMNS)


class PointHistoryCrud:
    """历史归档宽表的数据访问对象。"""

    async def insert_many(
        self, session: AsyncSession, rows: Sequence[Mapping[str, Any]]
    ) -> int:
        """批量幂等写入历史归档行并返回实际写入行数。

        Args: session, rows。
        """
        if not rows:
            return 0
        statement = (
            insert(PointHistory)
            .values(list(rows))
            .on_conflict_do_nothing(index_elements=list(PRIMARY_KEY_COLUMNS))
        )
        result = await session.execute(statement)
        return cast("CursorResult[Any]", result).rowcount

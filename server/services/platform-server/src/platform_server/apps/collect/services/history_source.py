"""提供归档宽表的只读查询数据源封装。"""

from collections.abc import Mapping
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from lib.db import Database
from lib.logging import get_logger
from platform_server.apps.collect.errors import HistoryUnavailable

_logger = get_logger("platform.collect.history")

_READ_ONLY = text("SET TRANSACTION READ ONLY")  # 事务只读声明语句


@dataclass(frozen=True)
class ReadOnlyHistorySource:
    """面向归档库的只读查询面。"""

    database: Database

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回按列名映射的行列表。Args: sql, params。"""
        try:
            return await self._read(sql, dict(params))
        except SQLAlchemyError as error:
            _logger.error(
                "history_query_failed",
                "归档库查询失败",
                error_type=type(error).__name__,
                **_driver_cause(error),
            )
            raise HistoryUnavailable(
                "历史数据暂时读不了，请稍后重试"
            ) from error

    async def _read(
        self, sql: str, params: dict[str, object]
    ) -> list[dict[str, object]]:
        """在只读事务中执行查询并提取映射行。Args: sql, params。"""
        async with self.database.session() as session:
            await session.execute(_READ_ONLY)
            rows = await session.execute(text(sql), params)
            return [dict(row) for row in rows.mappings().all()]


def _driver_cause(error: SQLAlchemyError) -> dict[str, str]:
    """提取数据库驱动异常类名与状态码字段。Args: error。"""
    cause = getattr(getattr(error, "orig", None), "__cause__", None)
    if cause is None:
        return {}
    return {
        "driver_error": type(cause).__name__,
        "sqlstate": str(getattr(cause, "sqlstate", "")),
    }

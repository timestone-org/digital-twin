"""提供台账数据变更后的脏信号登记能力（docs/DATASET_DESIGN.md §16）。"""

from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.logging import get_logger

_logger = get_logger("platform.dataset.dirty")

DIRTY_TABLES_KEY = "platform:dataset:dirty"  # 脏台账集合键名


class SetSink(Protocol):
    """定义向集合写入成员的最小协议。"""

    async def add_to_set(self, key: str, *members: str) -> None:
        """向指定集合添加成员。

        Args: key, members。
        """
        ...


@dataclass(frozen=True)
class DatasetDirtyLog:
    """封装台账脏信号的登记操作。"""

    sink: SetSink
    key: str = DIRTY_TABLES_KEY

    async def mark(self, table_code: str) -> None:
        """将指定台账标记为已变更。

        Args: table_code。
        """
        try:
            await self.sink.add_to_set(self.key, table_code)
        except Exception as error:
            _logger.warning(
                "dataset_dirty_mark_failed",
                "台账报脏未发出，大屏将由兜底轮次补上",
                table_code=table_code,
                error_type=type(error).__name__,
            )


def mark_dirty(
    session: AsyncSession, dirty: DatasetDirtyLog, table_code: str
) -> None:
    """登记事务提交后触发台账脏信号通知。

    Args: session, dirty, table_code。
    """
    after_commit(session, lambda: dirty.mark(table_code))

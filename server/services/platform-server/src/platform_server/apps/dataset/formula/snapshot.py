"""定义公式求值使用的行快照数据结构。"""

from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class RowSnapshot:
    """公式求值视角下的单行快照，包含时间戳与全部列值。"""

    ts: datetime
    values: dict[str, object]

    def get(self, key: str) -> object:
        """读取指定列的值。

        Args: key。
        """
        return self.values.get(key)

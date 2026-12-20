"""定义对话记忆层的短期窗口与摘要折叠协议及数据结构。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable


@dataclass(frozen=True)
class HistoryRow:
    """表示供记忆层消费的单条历史消息。"""

    role: str
    seq: int
    content_json: dict[str, Any]


@dataclass(frozen=True)
class Summary:
    """表示窗口外历史消息折叠后的摘要快照。"""

    through_seq: int
    text: str
    # 生成摘要的模型标识
    model: str


@runtime_checkable
class ShortTermStore(Protocol):
    """定义获取最近历史消息窗口的协议。"""

    def window(
        self, rows: Sequence[HistoryRow], limit: int, step: int
    ) -> list[HistoryRow]:
        """按窗口上限与脱落步长截取近期历史消息。

        Args: rows, limit, step。
        """
        ...


@runtime_checkable
class Summarizer(Protocol):
    """定义将窗口外历史消息折叠为摘要的协议。"""

    async def fold(
        self,
        dropped: Sequence[HistoryRow],
        through_seq: int,
        previous: Summary | None,
    ) -> Summary | None:
        """将脱落的历史消息折叠为摘要；无法生成时返回 None。

        Args: dropped, through_seq, previous。
        """
        ...

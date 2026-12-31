"""定义长期记忆存储与检索的领域类型与协议。"""

from dataclasses import dataclass
from typing import Literal, Protocol, runtime_checkable

Scope = Literal["user", "project"]  # 记忆条目归属范围


@dataclass(frozen=True)
class Knowledge:
    """表示待保存的一条长期记忆条目。"""

    scope: Scope
    owner_id: str
    title: str
    body: str


@dataclass(frozen=True)
class Remembered:
    """表示长期记忆保存操作的结果。"""

    id: str
    is_searchable: bool


@dataclass(frozen=True)
class Hit:
    """表示一条记忆检索命中结果。"""

    id: str
    title: str
    body: str
    score: float
    has_vector: bool


@dataclass(frozen=True)
class SearchReport:
    """表示记忆检索命中列表及完整性说明。"""

    hits: list[Hit]
    is_complete: bool
    note: str


@runtime_checkable
class LongTermStore(Protocol):
    """定义长期记忆读写与检索协议。"""

    @property
    def can_rank(self) -> bool:
        """判断当前是否具备向量排序检索能力。"""
        ...

    async def remember(self, item: Knowledge) -> Remembered:
        """保存一条长期记忆并返回保存结果。

        Args: item。
        """
        ...

    async def search(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> list[Hit]:
        """在指定归属范围内检索相似记忆。

        Args: query, scope, owner_id, limit。
        """
        ...

    async def search_report(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> SearchReport:
        """检索记忆并返回命中列表与完整性信息。

        Args: query, scope, owner_id, limit。
        """
        ...

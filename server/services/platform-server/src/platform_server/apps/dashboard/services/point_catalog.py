"""定义绑定校验所需的点位存在性只读查询协议及静态实现。"""

from dataclasses import dataclass, field
from typing import Protocol


class PointCatalog(Protocol):
    """提供点位存在性查询的只读协议。"""

    async def known_node_keys(
        self, node_keys: frozenset[str]
    ) -> frozenset[str]:
        """从给定的点位键集合中筛选出有效存在的点位键。

        Args: node_keys。
        """
        ...


@dataclass(frozen=True)
class StaticPointCatalog:
    """基于固定点位键集合提供存在性查询能力。"""

    known_keys: frozenset[str] = field(default_factory=frozenset[str])

    async def known_node_keys(
        self, node_keys: frozenset[str]
    ) -> frozenset[str]:
        """返回查询点位键与预置集合的交集。

        Args: node_keys。
        """
        return node_keys & self.known_keys

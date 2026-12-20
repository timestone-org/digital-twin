"""定义知识来源扩展协议、发现结果模型及通用错误。"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

from knowledge_server.apps.knowledge.services.parsing import RawItem
from lib.errors import AppError


@dataclass(frozen=True)
class DiscoveredItem:
    """表示来源发现的单个待摄取条目。"""

    external_ref: str
    title: str
    media_type: str = ""
    byte_size: int = 0
    content_hash: str = ""
    content: bytes = b""


@dataclass(frozen=True)
class DiscoveredPage:
    """表示来源分页发现的单页结果。"""

    items: tuple[DiscoveredItem, ...]
    cursor: str | None = None


class SourceUnavailable(AppError):
    """表示知识来源暂时不可用且支持重试。"""

    code = 52301
    http_status = 502
    is_retryable = True


@runtime_checkable
class KnowledgeSource(Protocol):
    """定义单路知识来源的对外协议。"""

    @property
    def kind(self) -> str:
        """返回该来源在注册表中的唯一标识。"""
        ...

    def config_schema(self) -> Mapping[str, Any]:
        """返回该来源的配置校验结构。"""
        ...

    async def discover(
        self, config: Mapping[str, Any], cursor: str | None
    ) -> DiscoveredPage:
        """从指定游标位置分页发现来源条目。

        Args: config, cursor。
        """
        ...

    async def fetch(self, config: Mapping[str, Any], ref: str) -> RawItem:
        """根据外部引用获取单条记录的原件内容。

        Args: config, ref。
        """
        ...


class IdentityRefresher(Protocol):
    """定义身份头续签能力协议。"""

    async def fresh(self, headers: dict[str, str]) -> dict[str, str]:
        """返回未过期的边缘签名身份头。Args: headers。"""
        ...

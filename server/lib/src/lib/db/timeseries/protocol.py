"""定义时序数据库引擎扩展协议、连接端点与能力声明。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, runtime_checkable


@dataclass(frozen=True)
class TimeSeriesEndpoint:
    """描述构建时序数据库连接串所需的端点与凭据参数。"""

    host: str
    port: int
    user: str
    password: str
    database: str
    driver: str | None = None
    options: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class TimeSeriesCapabilities:
    """声明时序数据库引擎的原生能力与写入约束。"""

    max_batch_rows: int


@runtime_checkable
class TimeSeriesDialectAdapter(Protocol):
    """定义时序数据库引擎适配器的统一扩展接口。"""

    @property
    def name(self) -> str:
        """返回时序引擎在注册表中的唯一标识名称。"""
        ...

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回与该时序引擎匹配的连接串后端名称元组。"""
        ...

    @property
    def default_port(self) -> int:
        """返回该时序引擎对应的默认服务端口号。"""
        ...

    @property
    def capabilities(self) -> TimeSeriesCapabilities:
        """返回该时序引擎的原生能力声明。"""
        ...

    @property
    def has_sqlalchemy_engine(self) -> bool:
        """声明该引擎是否支持通过 SQLAlchemy 异步引擎访问。"""
        ...

    def build_async_url(self, endpoint: TimeSeriesEndpoint) -> str:
        """根据端点信息生成异步访问连接串。

        Args: endpoint。
        """
        ...

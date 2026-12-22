"""定义向量数据库引擎扩展协议、连接端点与能力声明。"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

from lib.db.dialects.protocol import PoolProfile


@dataclass(frozen=True)
class VectorEndpoint:
    """描述构建向量数据库连接串所需的端点与凭据参数。"""

    host: str
    port: int
    user: str
    password: str
    database: str
    driver: str | None = None
    options: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class VectorCapabilities:
    """声明向量数据库引擎的检索能力与维度约束。"""

    has_sql_interface: bool
    has_hnsw_index: bool
    has_ivfflat_index: bool
    has_cosine_distance: bool
    has_inner_product: bool
    has_l2_distance: bool
    has_metadata_filtering: bool
    max_dimensions: int


@runtime_checkable
class VectorDialectAdapter(Protocol):
    """定义向量数据库引擎适配器的统一扩展接口。"""

    @property
    def name(self) -> str:
        """返回向量引擎在注册表中的唯一标识名称。"""
        ...

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回与该向量引擎匹配的连接串后端名称元组。"""
        ...

    @property
    def default_port(self) -> int:
        """返回该向量引擎对应的默认服务端口号。"""
        ...

    @property
    def capabilities(self) -> VectorCapabilities:
        """返回该向量引擎的原生能力声明。"""
        ...

    @property
    def has_sqlalchemy_engine(self) -> bool:
        """声明该引擎是否支持通过 SQLAlchemy 异步引擎访问。"""
        ...

    def build_async_url(self, endpoint: VectorEndpoint) -> str:
        """根据端点信息生成异步访问连接串。

        Args: endpoint。
        """
        ...

    def build_connect_args(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> dict[str, Any]:
        """生成传给底层异步驱动的连接参数字典。

        Args: profile, search_path。
        """
        ...

    def session_init_statements(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> tuple[str, ...]:
        """返回建立物理连接后需要执行的会话初始化语句。

        Args: profile, search_path。
        """
        ...

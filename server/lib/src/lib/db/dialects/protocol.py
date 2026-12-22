"""定义关系型数据库方言扩展协议、连接池配置与能力声明。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, runtime_checkable

from sqlalchemy.sql import ColumnElement

from lib.db.errors import ClassifiedDbError
from lib.db.namespace import NamespaceMode


@dataclass(frozen=True)
class PoolProfile:
    """定义数据库连接池容量与超时配置。

    规范见 docs/agents/runtime-resilience.md §3.1。
    """

    pool_size: int = 10
    max_overflow: int = 5
    connect_timeout_s: float = 5.0
    statement_timeout_ms: int = 2000
    lock_timeout_ms: int = 3000
    pool_recycle_s: int = 1800


DEFAULT_POOL = PoolProfile()  # 默认连接池配置


@dataclass(frozen=True)
class DatabaseEndpoint:
    """描述构建数据库连接串所需的端点与凭据参数。"""

    host: str
    port: int
    user: str
    password: str
    database: str
    driver: str | None = None


@dataclass(frozen=True)
class DialectCapabilities:
    """声明关系型数据库方言的原生能力与限制边界。"""

    has_returning: bool
    has_partial_index: bool
    has_nulls_not_distinct: bool
    has_native_array: bool
    has_advisory_xact_lock: bool
    has_skip_locked: bool
    has_key_share_lock: bool
    has_transactional_ddl: bool
    has_concurrent_index: bool
    max_identifier_length: int
    max_bind_params: int
    default_namespace_mode: NamespaceMode


@runtime_checkable
class RelationalDialectAdapter(Protocol):
    """定义关系型数据库方言适配器的统一扩展接口。"""

    @property
    def name(self) -> str:
        """返回方言在注册表中的唯一标识名称。"""
        ...

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回与该方言匹配的 SQLAlchemy URL 后端名称元组。"""
        ...

    @property
    def default_port(self) -> int:
        """返回该方言对应的默认服务端口号。"""
        ...

    @property
    def capabilities(self) -> DialectCapabilities:
        """返回该方言的原生能力声明。"""
        ...

    def build_async_url(self, endpoint: DatabaseEndpoint) -> str:
        """根据端点信息生成异步 SQLAlchemy 连接串。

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

    def classify_error(self, error: BaseException) -> ClassifiedDbError:
        """将驱动异常归一化为统一数据库错误分类。

        Args: error。
        """
        ...

    def ensure_namespace_sql(self, namespace: str) -> str:
        """返回幂等创建物理命名空间的 DDL 语句。

        Args: namespace。
        """
        ...

    def drop_namespace_sql(self, namespace: str) -> str:
        """返回删除物理命名空间的 DDL 语句。

        Args: namespace。
        """
        ...

    def read_only_transaction_sql(
        self, *, is_repeatable_read: bool = False
    ) -> str:
        """返回开启只读事务的方言语句。

        Args: is_repeatable_read。
        """
        ...

    def set_local_timeout_sql(
        self,
        *,
        statement_ms: int | None = None,
        lock_ms: int | None = None,
    ) -> tuple[str, ...]:
        """返回设置当前事务或语句超时的方言语句元组。

        Args: statement_ms, lock_ms。
        """
        ...

    def clock_expr(self) -> ColumnElement[datetime]:
        """返回数据库实时墙钟时间戳 SQL 表达式。"""
        ...

    def session_lock_acquire_sql(
        self, lock_key: str, *, timeout_s: int = 0
    ) -> tuple[str, dict[str, Any]]:
        """返回获取会话级排他锁的 SQL 与绑定参数。

        Args: lock_key, timeout_s。
        """
        ...

    def session_lock_release_sql(
        self, lock_key: str
    ) -> tuple[str, dict[str, Any]]:
        """返回释放会话级排他锁的 SQL 与绑定参数。

        Args: lock_key。
        """
        ...

    def is_session_lock_acquired(self, value: object) -> bool:
        """判断会话锁查询返回值是否表示成功取得锁。

        Args: value。
        """
        ...

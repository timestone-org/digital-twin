"""提供 PostgreSQL 关系型数据库方言适配器实现。"""

from __future__ import annotations

import hashlib
from datetime import datetime
from typing import Any
from urllib.parse import quote

from sqlalchemy import func
from sqlalchemy.sql import ColumnElement

from lib.db.dialects.protocol import (
    DatabaseEndpoint,
    DialectCapabilities,
    PoolProfile,
)
from lib.db.errors import ClassifiedDbError, classify_postgres_error
from lib.db.namespace import validate_namespace_identifier

POSTGRESQL_CAPABILITIES = DialectCapabilities(  # PostgreSQL 能力声明
    has_returning=True,
    has_partial_index=True,
    has_nulls_not_distinct=True,
    has_native_array=True,
    has_advisory_xact_lock=True,
    has_skip_locked=True,
    has_key_share_lock=True,
    has_transactional_ddl=True,
    has_concurrent_index=True,
    max_identifier_length=63,
    max_bind_params=32_767,
    default_namespace_mode="multi_schema",
)

_DEFAULT_DRIVER = "asyncpg"  # 默认异步驱动名


def _lock_pair(lock_key: str) -> tuple[int, int]:
    """将字符串锁键确定性映射为两个有符号 32 位整型咨询锁键。

    Args: lock_key。
    """
    digest = hashlib.blake2b(lock_key.encode("utf-8"), digest_size=8).digest()
    first = int.from_bytes(digest[:4], "big", signed=True)
    second = int.from_bytes(digest[4:], "big", signed=True)
    return first, second


class PostgresDialectAdapter:
    """实现 PostgreSQL 异步驱动与 SQL 方言适配逻辑。"""

    @property
    def name(self) -> str:
        """返回 PostgreSQL 方言标识名称。"""
        return "postgresql"

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回匹配的 SQLAlchemy 后端名集合。"""
        return ("postgresql", "postgres")

    @property
    def default_port(self) -> int:
        """返回 PostgreSQL 默认端口。"""
        return 5432

    @property
    def capabilities(self) -> DialectCapabilities:
        """返回 PostgreSQL 能力声明。"""
        return POSTGRESQL_CAPABILITIES

    def build_async_url(self, endpoint: DatabaseEndpoint) -> str:
        """构建带百分比转义凭据的 PostgreSQL 异步连接串。

        Args: endpoint。
        """
        driver = endpoint.driver or _DEFAULT_DRIVER
        user = quote(endpoint.user, safe="")
        password = quote(endpoint.password, safe="")
        return (
            f"postgresql+{driver}://{user}:{password}"
            f"@{endpoint.host}:{endpoint.port}/{endpoint.database}"
        )

    def build_connect_args(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> dict[str, Any]:
        """构建 asyncpg 连接参数及服务端会话变量。

        Args: profile, search_path。
        """
        server_settings = {
            "statement_timeout": str(profile.statement_timeout_ms),
            "lock_timeout": str(profile.lock_timeout_ms),
        }
        if search_path is not None:
            server_settings["search_path"] = search_path
        return {
            "timeout": profile.connect_timeout_s,
            "server_settings": server_settings,
        }

    def session_init_statements(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> tuple[str, ...]:
        """返回建连后额外初始化语句（asyncpg 已通过连接参数设置）。

        Args: profile, search_path。
        """
        del profile, search_path
        return ()

    def classify_error(self, error: BaseException) -> ClassifiedDbError:
        """按 PostgreSQL SQLSTATE 规则分类数据库异常。

        Args: error。
        """
        return classify_postgres_error(error)

    def ensure_namespace_sql(self, namespace: str) -> str:
        """返回创建 PostgreSQL schema 的幂等语句。

        Args: namespace。
        """
        safe = validate_namespace_identifier(namespace)
        return f'CREATE SCHEMA IF NOT EXISTS "{safe}"'

    def drop_namespace_sql(self, namespace: str) -> str:
        """返回级联删除 PostgreSQL schema 的语句。

        Args: namespace。
        """
        safe = validate_namespace_identifier(namespace)
        return f'DROP SCHEMA IF EXISTS "{safe}" CASCADE'

    def read_only_transaction_sql(
        self, *, is_repeatable_read: bool = False
    ) -> str:
        """返回 PostgreSQL 只读事务声明语句。

        Args: is_repeatable_read。
        """
        if is_repeatable_read:
            return "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"
        return "SET TRANSACTION READ ONLY"

    def set_local_timeout_sql(
        self,
        *,
        statement_ms: int | None = None,
        lock_ms: int | None = None,
    ) -> tuple[str, ...]:
        """返回事务局部超时设置语句。

        Args: statement_ms, lock_ms。
        """
        statements: list[str] = []
        if lock_ms is not None:
            statements.append(f"SET LOCAL lock_timeout = '{int(lock_ms)}ms'")
        if statement_ms is not None:
            statements.append(
                f"SET LOCAL statement_timeout = '{int(statement_ms)}ms'"
            )
        return tuple(statements)

    def clock_expr(self) -> ColumnElement[datetime]:
        """返回 PostgreSQL 实时墙钟表达式。"""
        return func.clock_timestamp()

    def session_lock_acquire_sql(
        self, lock_key: str, *, timeout_s: int = 0
    ) -> tuple[str, dict[str, Any]]:
        """返回获取 PostgreSQL 会话咨询锁的 SQL 与参数。

        Args: lock_key, timeout_s。
        """
        del timeout_s
        first, second = _lock_pair(lock_key)
        return (
            "SELECT pg_try_advisory_lock(:namespace, :resource)",
            {"namespace": first, "resource": second},
        )

    def session_lock_release_sql(
        self, lock_key: str
    ) -> tuple[str, dict[str, Any]]:
        """返回释放 PostgreSQL 会话咨询锁的 SQL 与参数。

        Args: lock_key。
        """
        first, second = _lock_pair(lock_key)
        return (
            "SELECT pg_advisory_unlock(:namespace, :resource)",
            {"namespace": first, "resource": second},
        )

    def is_session_lock_acquired(self, value: object) -> bool:
        """判断 PostgreSQL 会话锁返回值是否为真。

        Args: value。
        """
        return value is True

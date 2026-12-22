"""提供 MySQL 8.0+ 关系型数据库方言适配器实现。"""

from __future__ import annotations

import hashlib
import math
from datetime import datetime
from typing import Any
from urllib.parse import quote

from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql import ColumnElement
from sqlalchemy.sql.compiler import SQLCompiler
from sqlalchemy.sql.functions import FunctionElement

from lib.db.dialects.protocol import (
    DatabaseEndpoint,
    DialectCapabilities,
    PoolProfile,
)
from lib.db.errors import ClassifiedDbError, classify_mysql_error
from lib.db.namespace import validate_namespace_identifier
from lib.db.types import MySqlUtcDateTime

MYSQL_CAPABILITIES = DialectCapabilities(  # MySQL 8.0+ 能力声明
    has_returning=False,
    has_partial_index=False,
    has_nulls_not_distinct=False,
    has_native_array=False,
    has_advisory_xact_lock=False,
    has_skip_locked=True,
    has_key_share_lock=False,
    has_transactional_ddl=False,
    has_concurrent_index=False,
    max_identifier_length=64,
    max_bind_params=65_535,
    default_namespace_mode="multi_database",
)

_DEFAULT_DRIVER = "aiomysql"  # 默认异步驱动名
_STRICT_SQL_MODE = (  # 严格 SQL 模式配置值
    "STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,"
    "NO_ENGINE_SUBSTITUTION,ONLY_FULL_GROUP_BY,"
    "NO_ZERO_IN_DATE,NO_ZERO_DATE"
)
_BINARY_COLLATION = "utf8mb4_0900_bin"  # 大小写敏感排序规则
_MAX_LOCK_NAME_LENGTH = 64  # MySQL GET_LOCK 名称最大字符长度


class MySqlDialectAdapter:
    """实现 MySQL 8.0+ 异步驱动与 SQL 方言适配逻辑。"""

    @property
    def name(self) -> str:
        """返回 MySQL 方言标识名称。"""
        return "mysql"

    @property
    def backend_names(self) -> tuple[str, ...]:
        """返回匹配的 SQLAlchemy 后端名集合。"""
        return ("mysql", "mariadb")

    @property
    def default_port(self) -> int:
        """返回 MySQL 默认端口。"""
        return 3306

    @property
    def capabilities(self) -> DialectCapabilities:
        """返回 MySQL 8.0+ 能力声明。"""
        return MYSQL_CAPABILITIES

    def build_async_url(self, endpoint: DatabaseEndpoint) -> str:
        """构建带百分比转义凭据的 MySQL 异步连接串。

        Args: endpoint。
        """
        driver = endpoint.driver or _DEFAULT_DRIVER
        user = quote(endpoint.user, safe="")
        password = quote(endpoint.password, safe="")
        return (
            f"mysql+{driver}://{user}:{password}"
            f"@{endpoint.host}:{endpoint.port}/{endpoint.database}"
            "?charset=utf8mb4"
        )

    def build_connect_args(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> dict[str, Any]:
        """构建 MySQL 异步驱动连接参数。

        Args: profile, search_path。
        """
        del search_path
        return {
            "connect_timeout": max(1, math.ceil(profile.connect_timeout_s)),
            "charset": "utf8mb4",
            "autocommit": False,
        }

    def session_init_statements(
        self, profile: PoolProfile, *, search_path: str | None
    ) -> tuple[str, ...]:
        """返回 MySQL 建连后单次执行的 UTC、严格模式、排序规则与超时初始化语句。

        Args: profile, search_path。
        """
        del search_path
        lock_timeout_s = max(1, math.ceil(profile.lock_timeout_ms / 1000))
        statement_ms = max(0, int(profile.statement_timeout_ms))
        return (
            "SET SESSION "
            "time_zone = '+00:00', "
            f"sql_mode = '{_STRICT_SQL_MODE}', "
            f"collation_connection = '{_BINARY_COLLATION}', "
            f"max_execution_time = {statement_ms}, "
            f"innodb_lock_wait_timeout = {lock_timeout_s}",
        )

    def classify_error(self, error: BaseException) -> ClassifiedDbError:
        """按 MySQL 错误号规则分类数据库异常。

        Args: error。
        """
        return classify_mysql_error(error)

    def ensure_namespace_sql(self, namespace: str) -> str:
        """返回创建大小写敏感 MySQL 逻辑库的幂等语句。

        Args: namespace。
        """
        safe = validate_namespace_identifier(namespace)
        return (
            f"CREATE DATABASE IF NOT EXISTS `{safe}` "
            f"CHARACTER SET utf8mb4 COLLATE {_BINARY_COLLATION}"
        )

    def drop_namespace_sql(self, namespace: str) -> str:
        """返回删除 MySQL 逻辑库的语句。

        Args: namespace。
        """
        safe = validate_namespace_identifier(namespace)
        return f"DROP DATABASE IF EXISTS `{safe}`"

    def read_only_transaction_sql(
        self, *, is_repeatable_read: bool = False
    ) -> str:
        """返回 MySQL 只读事务声明语句。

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
        """返回 MySQL 会话超时设置语句。

        Args: statement_ms, lock_ms。
        """
        statements: list[str] = []
        if lock_ms is not None:
            lock_s = max(1, math.ceil(lock_ms / 1000))
            statements.append(
                f"SET SESSION innodb_lock_wait_timeout = {lock_s}"
            )
        if statement_ms is not None:
            statements.append(
                f"SET SESSION max_execution_time = {max(0, int(statement_ms))}"
            )
        return tuple(statements)

    def clock_expr(self) -> ColumnElement[datetime]:
        """返回 MySQL 微秒精度实时墙钟表达式。"""
        return _MySqlSysDate()

    def session_lock_acquire_sql(
        self, lock_key: str, *, timeout_s: int = 0
    ) -> tuple[str, dict[str, Any]]:
        """返回获取 MySQL 会话命名锁的 SQL 与参数。

        Args: lock_key, timeout_s。
        """
        return (
            "SELECT GET_LOCK(:lock_name, :timeout_s)",
            {
                "lock_name": _bounded_lock_name(lock_key),
                "timeout_s": max(0, int(timeout_s)),
            },
        )

    def session_lock_release_sql(
        self, lock_key: str
    ) -> tuple[str, dict[str, Any]]:
        """返回释放 MySQL 会话命名锁的 SQL 与参数。

        Args: lock_key。
        """
        return (
            "SELECT RELEASE_LOCK(:lock_name)",
            {"lock_name": _bounded_lock_name(lock_key)},
        )

    def is_session_lock_acquired(self, value: object) -> bool:
        """判断 MySQL GET_LOCK 返回值是否为 1。

        Args: value。
        """
        return value == 1


def _bounded_lock_name(lock_key: str) -> str:
    """将锁键截断或哈希规范化到 MySQL 64 字符上限内。

    Args: lock_key。
    """
    if len(lock_key) <= _MAX_LOCK_NAME_LENGTH:
        return lock_key
    digest = hashlib.sha256(lock_key.encode("utf-8")).hexdigest()[:32]
    return f"lk:{digest}"


class _MySqlSysDate(FunctionElement[datetime]):
    """表示 MySQL 微秒精度 SYSDATE(6) 墙钟表达式。"""

    type = MySqlUtcDateTime()
    inherit_cache = True


@compiles(_MySqlSysDate)
def _compile_mysql_sysdate(
    element: _MySqlSysDate, compiler: SQLCompiler, **kwargs: Any
) -> str:
    """将微秒实时墙钟编译为 SYSDATE(6)。

    Args: element, compiler, kwargs。
    """
    del element, compiler, kwargs
    return "SYSDATE(6)"

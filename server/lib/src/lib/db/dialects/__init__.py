"""导出关系型数据库方言协议、内置适配器与注册表入口。"""

from lib.db.dialects.mysql import MYSQL_CAPABILITIES, MySqlDialectAdapter
from lib.db.dialects.postgresql import (
    POSTGRESQL_CAPABILITIES,
    PostgresDialectAdapter,
)
from lib.db.dialects.protocol import (
    DEFAULT_POOL,
    DatabaseEndpoint,
    DialectCapabilities,
    PoolProfile,
    RelationalDialectAdapter,
)
from lib.db.dialects.registry import (
    BUILTIN_DIALECTS,
    DEFAULT_DIALECT_REGISTRY,
    DialectRegistry,
    UnsupportedDialect,
    get_dialect,
    resolve_dialect,
    supported_dialects,
)

__all__ = [
    "BUILTIN_DIALECTS",
    "DEFAULT_DIALECT_REGISTRY",
    "DEFAULT_POOL",
    "MYSQL_CAPABILITIES",
    "POSTGRESQL_CAPABILITIES",
    "DatabaseEndpoint",
    "DialectCapabilities",
    "DialectRegistry",
    "MySqlDialectAdapter",
    "PoolProfile",
    "PostgresDialectAdapter",
    "RelationalDialectAdapter",
    "UnsupportedDialect",
    "get_dialect",
    "resolve_dialect",
    "supported_dialects",
]

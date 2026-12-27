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
    UnsupportedDialect,
    get_dialect,
    resolve_dialect,
)

__all__ = [
    "DEFAULT_POOL",
    "MYSQL_CAPABILITIES",
    "POSTGRESQL_CAPABILITIES",
    "DatabaseEndpoint",
    "DialectCapabilities",
    "MySqlDialectAdapter",
    "PoolProfile",
    "PostgresDialectAdapter",
    "RelationalDialectAdapter",
    "UnsupportedDialect",
    "get_dialect",
    "resolve_dialect",
]

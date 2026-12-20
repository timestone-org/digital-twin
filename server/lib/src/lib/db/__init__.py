"""导出数据库基础设施组件与通用数据访问接口。

规范见 docs/agents/database-standard.md。
"""

from lib.db.base import NAMING_CONVENTION, make_declarative_base
from lib.db.commit import commit_before_receipt
from lib.db.crud import CrudBase
from lib.db.engine import Database, PoolProfile
from lib.db.hooks import (
    AfterCommitHook,
    after_commit,
    run_after_commit_hooks,
)
from lib.db.like import LIKE_ESCAPE, escape_like
from lib.db.mixins import TimestampMixin, UuidPrimaryKeyMixin
from lib.db.readonly_source import (
    ReadOnlySqlSource,
    SourceProfile,
    quote_identifier,
)

__all__ = [
    "LIKE_ESCAPE",
    "NAMING_CONVENTION",
    "AfterCommitHook",
    "CrudBase",
    "Database",
    "PoolProfile",
    "ReadOnlySqlSource",
    "SourceProfile",
    "TimestampMixin",
    "UuidPrimaryKeyMixin",
    "after_commit",
    "commit_before_receipt",
    "escape_like",
    "make_declarative_base",
    "quote_identifier",
    "run_after_commit_hooks",
]

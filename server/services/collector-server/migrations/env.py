"""collector-server 的跨方言 Alembic 迁移入口，只纳管 `collect` 模式对象。"""

from alembic import context

from collector_server.apps.collect.models import Base
from collector_server.migration_settings import DB_SCHEMA, MigrationSettings
from lib.config import load_settings_or_exit
from lib.db import MigrationSpec, run_service_migrations

config = context.config
target_metadata = Base.metadata
_NON_PG_DEDICATED_TABLES = frozenset({"point_history"})  # 独立时序库承载表

_settings = load_settings_or_exit(MigrationSettings)

run_service_migrations(
    MigrationSpec(
        schema=DB_SCHEMA,
        target_metadata=target_metadata,
        dsn=_settings.dsn(),
        dialect=_settings.db_engine,
        namespace=_settings.namespace_config(),
        excluded_non_pg_tables=_NON_PG_DEDICATED_TABLES,
    )
)

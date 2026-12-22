"""auth-server 的跨方言 Alembic 迁移入口，只纳管 `auth` 模式对象。"""

from alembic import context

from auth_server.apps.auth.models import Base
from auth_server.settings import DB_SCHEMA, Settings
from lib.config import load_settings_or_exit
from lib.db import MigrationSpec, run_service_migrations

config = context.config
target_metadata = Base.metadata

_settings = load_settings_or_exit(Settings)

run_service_migrations(
    MigrationSpec(
        schema=DB_SCHEMA,
        target_metadata=target_metadata,
        dsn=_settings.dsn(),
        dialect=_settings.db_engine,
        namespace=_settings.namespace_config(),
    )
)

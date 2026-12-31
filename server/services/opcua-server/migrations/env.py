"""opcua-server 的跨方言 Alembic 迁移入口，只纳管 `opcua` 模式对象。"""

from alembic import context

from lib.config import load_settings_or_exit
from lib.db import MigrationSpec, run_service_migrations
from opcua_server.apps.instance.models import Base
from opcua_server.settings import DB_SCHEMA, MigrationSettings

config = context.config
target_metadata = Base.metadata

_settings = load_settings_or_exit(MigrationSettings)

run_service_migrations(
    MigrationSpec(
        schema=DB_SCHEMA,
        target_metadata=target_metadata,
        dsn=_settings.dsn(),
        dialect=_settings.db_engine,
        namespace=_settings.namespace_config(),
    )
)

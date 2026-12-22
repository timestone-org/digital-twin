"""ai-server/knowledge 跨方言 Alembic 迁移入口，仅纳管 knowledge 模式。"""

from alembic import context

from knowledge_server import runtime_params_store
from knowledge_server.apps.chat import models as chat_models
from knowledge_server.apps.knowledge import models as knowledge_models
from knowledge_server.orm import Base
from knowledge_server.settings import DB_SCHEMA, MigrationSettings
from lib.config import load_settings_or_exit
from lib.db import MigrationSpec, run_service_migrations

config = context.config
_REGISTERED = (knowledge_models, chat_models, runtime_params_store)
target_metadata = [Base.metadata]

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

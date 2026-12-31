"""ai-server/assistant 跨方言 Alembic 迁移入口，仅纳管 assistant 模式。"""

from alembic import context

from ai_assistant.apps.chat.models import Base as ChatBase
from ai_assistant.apps.credential.models import Base as CredentialBase
from ai_assistant.runtime_params_store import Base as RuntimeParamsBase
from ai_assistant.settings import DB_SCHEMA, MigrationSettings
from lib.config import load_settings_or_exit
from lib.db import MigrationSpec, run_service_migrations

config = context.config
target_metadata = [
    ChatBase.metadata,
    CredentialBase.metadata,
    RuntimeParamsBase.metadata,
]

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

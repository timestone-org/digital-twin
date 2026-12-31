"""platform-server 的跨方言 Alembic 迁移入口，只纳管 `platform` 模式对象。"""

from alembic import context

from lib.config import load_settings_or_exit
from lib.db import MigrationSpec, run_service_migrations
from platform_server.apps.assets.models import Base as AssetsBase
from platform_server.apps.collect.models import Base as CollectBase
from platform_server.apps.dashboard.models import Base as DashboardBase
from platform_server.apps.dataset.models import Base as DatasetBase
from platform_server.apps.hvac.models import Base as HvacBase
from platform_server.apps.modeling.models import Base as ModelingBase
from platform_server.apps.report.models import Base as ReportBase
from platform_server.apps.runtime_params.models import Base as RuntimeParamsBase
from platform_server.settings import DB_SCHEMA, Settings

config = context.config
target_metadata = [
    HvacBase.metadata,
    DashboardBase.metadata,
    CollectBase.metadata,
    DatasetBase.metadata,
    RuntimeParamsBase.metadata,
    AssetsBase.metadata,
    ModelingBase.metadata,
    ReportBase.metadata,
]
_EXCLUDED_TABLES = frozenset(  # 由 AI 服务独立管理的存量目录表
    {"llm_providers", "llm_assignments", "llm_provider_credentials"}
)
_NON_PG_DEDICATED_TABLES = frozenset(  # 非 PG 部署下改由独立时序/向量库承载的表
    {"dataset_records", "collect_point_embeddings"}
)

_settings = load_settings_or_exit(Settings)


def include_object(
    _object: object,
    name: str | None,
    type_: str,
    _reflected: bool,
    _compare_to: object,
) -> bool:
    """排除存量 AI 目录表并只纳管本服务模式对象。

    Args: _object, name, type_, _reflected, _compare_to。
    """
    return not (type_ == "table" and name in _EXCLUDED_TABLES)


run_service_migrations(
    MigrationSpec(
        schema=DB_SCHEMA,
        target_metadata=target_metadata,
        dsn=_settings.dsn(),
        dialect=_settings.db_engine,
        namespace=_settings.namespace_config(),
        include_object=include_object,
        excluded_non_pg_tables=_NON_PG_DEDICATED_TABLES,
    )
)

"""提供跨关系型数据库方言的统一 Alembic 迁移运行器与超时原语。"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from alembic import context
from alembic.script import ScriptDirectory
from sqlalchemy import MetaData, Table, pool, text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from lib.db.dialects.protocol import RelationalDialectAdapter
from lib.db.dialects.registry import resolve_dialect
from lib.db.locks import ensure_tx_lock_table_sync
from lib.db.namespace import NamespaceConfig

IncludeObjectFn = Callable[
    [Any, str | None, str, bool, Any], bool
]  # Alembic 对象过滤回调类型


@dataclass(frozen=True)
class MigrationSpec:
    """描述单条服务迁移链的目标模式、元数据与命名空间映射。"""

    schema: str
    target_metadata: MetaData | Sequence[MetaData]
    dsn: str
    dialect: str | RelationalDialectAdapter | None = None
    namespace: NamespaceConfig | None = None
    include_object: IncludeObjectFn | None = None
    excluded_non_pg_tables: frozenset[str] = frozenset()


def set_migration_timeouts(
    connection: Connection,
    *,
    lock_timeout_s: int = 3,
    statement_timeout_s: int = 60,
) -> None:
    """按连接所属方言设置迁移期锁超时与语句超时。

    Args: connection, lock_timeout_s, statement_timeout_s。
    """
    dialect = resolve_dialect(str(connection.engine.url))
    statements = dialect.set_local_timeout_sql(
        lock_ms=lock_timeout_s * 1000,
        statement_ms=statement_timeout_s * 1000,
    )
    for sql in statements:
        connection.execute(text(sql))


def _version_table_name(schema: str, namespace: NamespaceConfig) -> str:
    """在单模式合并部署下按逻辑模式隔离 Alembic 版本表名。

    Args: schema, namespace。
    """
    if namespace.mode == "single_schema":
        return f"alembic_version_{schema}"
    return "alembic_version"


def _make_include_filter(
    schema: str, extra: IncludeObjectFn | None
) -> IncludeObjectFn:
    """构造限制仅纳入目标模式的 Alembic 对象过滤函数。

    Args: schema, extra。
    """

    def _include(
        schema_object: Any,
        name: str | None,
        type_: str,
        is_reflected: bool,
        compare_to: Any,
    ) -> bool:
        """过滤非目标模式的数据库对象。

        Args: schema_object, name, type_, is_reflected, compare_to。
        """
        if type_ == "table":
            table_schema = getattr(schema_object, "schema", None)
            if table_schema not in (None, schema):
                return False
        if extra is not None:
            return extra(schema_object, name, type_, is_reflected, compare_to)
        return True

    return _include


def _iter_metadatas(
    target_metadata: MetaData | Sequence[MetaData],
) -> tuple[MetaData, ...]:
    """将单个或多个 MetaData 归一化为元组。

    Args: target_metadata。
    """
    if isinstance(target_metadata, MetaData):
        return (target_metadata,)
    return tuple(target_metadata)


def _bootstrap_non_pg_fresh_schema(
    connection: Connection,
    bound: Connection,
    *,
    spec: MigrationSpec,
) -> bool:
    """在非 PostgreSQL 首次初始化时基于可移植 ORM 元数据建表并盖章至最新版本。

    Args: connection, bound, spec。
    """
    migration_context = context.get_context()
    current_heads = migration_context.get_current_heads()
    if current_heads:
        return False
    for metadata in _iter_metadatas(spec.target_metadata):
        tables: list[Table] = [
            table
            for table in metadata.sorted_tables
            if table.name not in spec.excluded_non_pg_tables
            and table.schema in (None, spec.schema)
        ]
        if tables:
            metadata.create_all(bind=bound, tables=tables, checkfirst=True)
    script = ScriptDirectory.from_config(context.config)
    with context.begin_transaction():
        migration_context.stamp(script, "head")
    connection.commit()
    return True


def _run_sync_migrations(
    connection: Connection,
    *,
    adapter: RelationalDialectAdapter,
    physical_schema: str,
    version_table: str,
    translate_map: Mapping[str, str],
    spec: MigrationSpec,
) -> None:
    """在同步连接上先创建命名空间并提交，再执行迁移或非 PG 首次初始化。

    Args: connection, adapter, physical_schema, version_table,
        translate_map, spec。
    """
    connection.execute(text(adapter.ensure_namespace_sql(physical_schema)))
    if not adapter.capabilities.has_advisory_xact_lock:
        ensure_tx_lock_table_sync(connection, schema=physical_schema)
    connection.commit()
    bound = (
        connection.execution_options(schema_translate_map=dict(translate_map))
        if translate_map
        else connection
    )
    context.configure(
        connection=bound,
        target_metadata=spec.target_metadata,
        version_table=version_table,
        version_table_schema=physical_schema,
        include_schemas=True,
        include_object=_make_include_filter(spec.schema, spec.include_object),
        compare_type=True,
    )
    if adapter.name != "postgresql" and _bootstrap_non_pg_fresh_schema(
        connection, bound, spec=spec
    ):
        return
    with context.begin_transaction():
        context.run_migrations()


async def _run_online(
    *,
    adapter: RelationalDialectAdapter,
    physical_schema: str,
    version_table: str,
    translate_map: Mapping[str, str],
    spec: MigrationSpec,
) -> None:
    """建立临时异步引擎并在线执行服务迁移。

    Args: adapter, physical_schema, version_table, translate_map, spec。
    """
    engine = async_engine_from_config(
        {"sqlalchemy.url": spec.dsn},
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    try:
        async with engine.connect() as connection:
            await connection.run_sync(
                _run_sync_migrations,
                adapter=adapter,
                physical_schema=physical_schema,
                version_table=version_table,
                translate_map=translate_map,
                spec=spec,
            )
            await connection.commit()
    finally:
        await engine.dispose()


def run_service_migrations(spec: MigrationSpec) -> None:
    """以统一口径执行单个服务的在线或离线 Alembic 迁移。

    Args: spec。
    """
    adapter = resolve_dialect(spec.dsn, dialect=spec.dialect)
    effective_ns = spec.namespace or NamespaceConfig(
        mode=adapter.capabilities.default_namespace_mode
    )
    physical_schema = effective_ns.resolve(spec.schema)
    version_table = _version_table_name(spec.schema, effective_ns)
    translate_map = effective_ns.translate_map((spec.schema,))
    if context.is_offline_mode():
        context.configure(
            url=spec.dsn,
            target_metadata=spec.target_metadata,
            version_table=version_table,
            version_table_schema=physical_schema,
            include_schemas=True,
            include_object=_make_include_filter(
                spec.schema, spec.include_object
            ),
            literal_binds=True,
            compare_type=True,
            dialect_opts={"paramstyle": "named"},
        )
        with context.begin_transaction():
            context.run_migrations()
        return
    asyncio.run(
        _run_online(
            adapter=adapter,
            physical_schema=physical_schema,
            version_table=version_table,
            translate_map=translate_map,
            spec=spec,
        )
    )

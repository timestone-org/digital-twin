"""为独立时序库、向量库及非 PG 共享目录表初始化结构。"""

from __future__ import annotations

import asyncio

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from ai_server.apps.llm_providers.models import Base as LlmCatalogBase
from lib.db import (
    NamespaceConfig,
    TimeSeriesEndpoint,
    VectorEndpoint,
    get_dialect,
    get_timeseries_adapter,
    get_vector_adapter,
)

_PGVECTOR_HNSW_MAX_DIMS = 2000  # pgvector 单精度 vector HNSW 索引维度上限
_FALLBACK_PRIMARY_DIMS = 1024  # 2048 维走 halfvec(2048) 时主表回退维度

# 独立时序库建表与压缩超表语句（与各服务迁移保持一致且无跨库外键）
_TIMESERIES_DDL: tuple[str, ...] = (
    'CREATE SCHEMA IF NOT EXISTS "collect"',
    'CREATE SCHEMA IF NOT EXISTS "platform"',
    "CREATE EXTENSION IF NOT EXISTS timescaledb",
    """
    CREATE TABLE IF NOT EXISTS collect.point_history (
        source_id UUID NOT NULL,
        point_code TEXT NOT NULL,
        ts TIMESTAMPTZ NOT NULL,
        value_num DOUBLE PRECISION,
        value_text TEXT,
        quality TEXT NOT NULL DEFAULT 'good',
        CONSTRAINT ck_point_history_quality
            CHECK (quality IN ('good', 'uncertain', 'bad')),
        CONSTRAINT pk_point_history PRIMARY KEY (source_id, point_code, ts)
    )
    """,
    """
    SELECT create_hypertable(
        'collect.point_history',
        'ts',
        chunk_time_interval => INTERVAL '6 hours',
        create_default_indexes => FALSE,
        if_not_exists => TRUE
    )
    """,
    """
    ALTER TABLE collect.point_history SET (
        timescaledb.compress,
        timescaledb.compress_segmentby = 'source_id, point_code',
        timescaledb.compress_orderby = 'ts DESC'
    )
    """,
    """
    SELECT add_compression_policy(
        'collect.point_history',
        INTERVAL '7 days',
        if_not_exists => TRUE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS platform.dataset_records (
        table_id UUID NOT NULL,
        ts TIMESTAMPTZ NOT NULL,
        row_id UUID NOT NULL,
        values_json JSONB NOT NULL,
        overrides_json JSONB,
        computed_json JSONB,
        compute_error JSONB,
        samples_json JSONB,
        source TEXT NOT NULL,
        created_by TEXT,
        created_by_name TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT ck_dataset_records_source_known
            CHECK (source IN ('collect', 'import', 'manual')),
        CONSTRAINT pk_dataset_records PRIMARY KEY (table_id, ts, row_id)
    )
    """,
    """
    SELECT create_hypertable(
        'platform.dataset_records',
        'ts',
        chunk_time_interval => INTERVAL '7 days',
        create_default_indexes => FALSE,
        if_not_exists => TRUE
    )
    """,
    """
    ALTER TABLE platform.dataset_records SET (
        timescaledb.compress,
        timescaledb.compress_segmentby = 'table_id',
        timescaledb.compress_orderby = 'ts DESC, row_id DESC'
    )
    """,
    """
    SELECT add_compression_policy(
        'platform.dataset_records',
        INTERVAL '30 days',
        if_not_exists => TRUE
    )
    """,
)

_PLATFORM_VECTOR_DDL: tuple[str, ...] = (  # 平台点位向量表初始化语句
    'CREATE SCHEMA IF NOT EXISTS "platform"',
    'CREATE SCHEMA IF NOT EXISTS "knowledge"',
    "CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA knowledge",
    """
    CREATE TABLE IF NOT EXISTS platform.collect_point_embeddings (
        point_id UUID PRIMARY KEY,
        content_hash TEXT NOT NULL,
        model_signature TEXT NOT NULL,
        embedding DOUBLE PRECISION[],
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS ix_collect_point_embeddings_signature
    ON platform.collect_point_embeddings (model_signature)
    """,
)


def primary_vector_width(dimensions: int) -> int:
    """将超出 pgvector HNSW 单精度上限的配置维度折算为主表宽度。

    Args: dimensions。
    """
    width = int(dimensions)
    if width > _PGVECTOR_HNSW_MAX_DIMS:
        return _FALLBACK_PRIMARY_DIMS
    return width


def _vector_ddl(
    dimensions: int, *, include_knowledge: bool = True
) -> tuple[str, ...]:
    """生成独立向量库初始化 DDL 语句序列。

    Args: dimensions, include_knowledge。
    """
    if not include_knowledge:
        return _PLATFORM_VECTOR_DDL
    width = primary_vector_width(dimensions)
    return (
        *_PLATFORM_VECTOR_DDL,
        f"""
        CREATE TABLE IF NOT EXISTS knowledge.kb_chunk_embeddings (
            chunk_id UUID PRIMARY KEY,
            base_id UUID NOT NULL,
            embedding knowledge.vector({width}) NOT NULL,
            embedding_model TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """,
        """
        CREATE INDEX IF NOT EXISTS ix_kb_chunk_embeddings_base_model
        ON knowledge.kb_chunk_embeddings (base_id, embedding_model)
        """,
        """
        CREATE INDEX IF NOT EXISTS ix_kb_chunk_embeddings_hnsw
        ON knowledge.kb_chunk_embeddings
        USING hnsw (embedding knowledge.vector_cosine_ops)
        """,
        """
        CREATE TABLE IF NOT EXISTS knowledge.kb_chunk_embeddings_2048 (
            chunk_id UUID PRIMARY KEY,
            base_id UUID NOT NULL,
            embedding knowledge.halfvec(2048) NOT NULL,
            embedding_model TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """,
        """
        CREATE INDEX IF NOT EXISTS ix_kb_chunk_embeddings_2048_base
        ON knowledge.kb_chunk_embeddings_2048 (base_id)
        """,
        """
        CREATE INDEX IF NOT EXISTS ix_kb_chunk_embeddings_2048_hnsw
        ON knowledge.kb_chunk_embeddings_2048
        USING hnsw (embedding knowledge.halfvec_cosine_ops)
        """,
        f"""
        CREATE TABLE IF NOT EXISTS knowledge.kb_generation_embeddings (
            generation_id UUID NOT NULL,
            chunk_id UUID NOT NULL,
            embedding knowledge.vector({width}) NOT NULL,
            PRIMARY KEY (generation_id, chunk_id)
        )
        """,
        """
        CREATE INDEX IF NOT EXISTS ix_kb_generation_embeddings_hnsw
        ON knowledge.kb_generation_embeddings
        USING hnsw (embedding knowledge.vector_cosine_ops)
        """,
        """
        CREATE TABLE IF NOT EXISTS knowledge.kb_generation_embeddings_2048 (
            generation_id UUID NOT NULL,
            chunk_id UUID NOT NULL,
            embedding knowledge.halfvec(2048) NOT NULL,
            PRIMARY KEY (generation_id, chunk_id)
        )
        """,
        """
        CREATE INDEX IF NOT EXISTS ix_kb_generation_embeddings_2048_hnsw
        ON knowledge.kb_generation_embeddings_2048
        USING hnsw (embedding knowledge.halfvec_cosine_ops)
        """,
        f"""
        CREATE TABLE IF NOT EXISTS knowledge.kb_ingest_vectors (
            document_id UUID NOT NULL,
            attempt UUID NOT NULL,
            ordinal INTEGER NOT NULL,
            embedding knowledge.vector({width}) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (document_id, attempt, ordinal)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS knowledge.kb_ingest_vectors_2048 (
            document_id UUID NOT NULL,
            attempt UUID NOT NULL,
            ordinal INTEGER NOT NULL,
            embedding knowledge.halfvec(2048) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (document_id, attempt, ordinal)
        )
        """,
    )


async def _wait_engine_ready(
    engine: AsyncEngine, *, timeout_s: float, label: str
) -> None:
    """在限定时间内循环探测独立库连通性，超时则抛出运行期异常。

    Args: engine, timeout_s, label。
    """
    deadline = asyncio.get_running_loop().time() + max(timeout_s, 0.05)
    while asyncio.get_running_loop().time() < deadline:
        remaining = deadline - asyncio.get_running_loop().time()
        try:
            async with asyncio.timeout(min(5.0, remaining)):
                async with engine.connect() as connection:
                    await connection.execute(text("SELECT 1"))
            return
        except (SQLAlchemyError, OSError, TimeoutError):
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining > 0:
                await asyncio.sleep(min(1.0, remaining))
    raise RuntimeError(f"{label}未就绪，初始化等待已超时")


async def _run_ddl(engine: AsyncEngine, statements: tuple[str, ...]) -> None:
    """在事务中顺序执行幂等初始化 DDL 语句。Args: engine, statements。"""
    async with engine.begin() as connection:
        for sql in statements:
            await connection.execute(text(sql))


async def bootstrap_timeseries_tier(
    engine_name: str,
    endpoint: TimeSeriesEndpoint,
    *,
    wait_timeout_s: float = 30.0,
) -> None:
    """等待并初始化独立时序库的超表与压缩策略。

    Args: engine_name, endpoint, wait_timeout_s。
    """
    adapter = get_timeseries_adapter(engine_name)
    if not adapter.has_sqlalchemy_engine:
        return
    engine = create_async_engine(
        adapter.build_async_url(endpoint),
        poolclass=NullPool,
        hide_parameters=True,
    )
    try:
        await _wait_engine_ready(
            engine, timeout_s=wait_timeout_s, label="独立时序库"
        )
        await _run_ddl(engine, _TIMESERIES_DDL)
    finally:
        await engine.dispose()


async def bootstrap_vector_tier(
    engine_name: str,
    endpoint: VectorEndpoint,
    *,
    embedding_dimensions: int = 1024,
    include_knowledge: bool = True,
    wait_timeout_s: float = 30.0,
) -> None:
    """等待并初始化独立向量库的向量表与 HNSW 索引结构。

    Args: engine_name, endpoint, embedding_dimensions, include_knowledge,
        wait_timeout_s。
    """
    adapter = get_vector_adapter(engine_name)
    if not adapter.has_sqlalchemy_engine:
        return
    engine = create_async_engine(
        adapter.build_async_url(endpoint),
        poolclass=NullPool,
        hide_parameters=True,
    )
    try:
        await _wait_engine_ready(
            engine, timeout_s=wait_timeout_s, label="独立向量库"
        )
        await _run_ddl(
            engine,
            _vector_ddl(
                embedding_dimensions, include_knowledge=include_knowledge
            ),
        )
    finally:
        await engine.dispose()


async def bootstrap_non_pg_ai_catalog(
    dsn: str,
    *,
    db_engine: str,
    namespace: NamespaceConfig,
) -> None:
    """在非 PostgreSQL 关系库上幂等建出共享模型目录表。

    Args: dsn, db_engine, namespace。
    """
    adapter = get_dialect(db_engine)
    if adapter.name == "postgresql":
        return

    physical_platform = namespace.resolve("platform")
    translate_map = namespace.translate_map(("platform",))
    engine = create_async_engine(
        dsn,
        poolclass=NullPool,
        hide_parameters=True,
    )
    try:
        async with engine.begin() as connection:
            await connection.execute(
                text(adapter.ensure_namespace_sql(physical_platform))
            )
        async with engine.begin() as connection:
            await connection.run_sync(
                lambda sync_conn: LlmCatalogBase.metadata.create_all(
                    bind=sync_conn.execution_options(
                        schema_translate_map=dict(translate_map)
                    ),
                    checkfirst=True,
                )
            )
    finally:
        await engine.dispose()

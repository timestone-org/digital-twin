"""为独立时序库、向量库及非 PG 共享目录表初始化结构。"""

from __future__ import annotations

import asyncio
from dataclasses import replace

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from ai_server.apps.llm_providers.models import Base as LlmCatalogBase
from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    AsyncTdengineClient,
    MilvusAdapter,
    MilvusCollectionSpec,
    MilvusFieldSpec,
    MilvusIndexSpec,
    NamespaceConfig,
    PoolProfile,
    TdengineAdapter,
    TimeSeriesEndpoint,
    VectorEndpoint,
    get_dialect,
    get_timeseries_adapter,
    get_vector_adapter,
    quote_tdengine_ident,
    validate_milvus_ident,
)
from timeseries import (
    TDENGINE_DATASET_RECORDS_STABLE,
    TDENGINE_POINT_HISTORY_STABLE,
)

_PGVECTOR_HNSW_MAX_DIMS = 2000  # pgvector 单精度 vector HNSW 索引维度上限
_FALLBACK_PRIMARY_DIMS = 1024  # 2048 维走 halfvec(2048) 时主表回退维度
_TDENGINE_DB_OPTIONS = (  # TDengine 3.3 建库存储、缓存与保留策略参数
    "PRECISION 'us' DURATION 10d KEEP 36500d BUFFER 256 COMP 2 "
    "CACHEMODEL 'both' CACHESIZE 64 VGROUPS 4 STT_TRIGGER 2 "
    "MINROWS 100 MAXROWS 4096 WAL_LEVEL 2 WAL_FSYNC_PERIOD 3000"
)
_TDENGINE_BOOTSTRAP_PROFILE = PoolProfile(  # TDengine 自举阶段单连接池预算
    pool_size=1,
    max_overflow=0,
    connect_timeout_s=5.0,
    statement_timeout_ms=15000,
)
_MILVUS_BOOTSTRAP_PROFILE = PoolProfile(  # Milvus 自举阶段单连接池预算
    pool_size=1,
    max_overflow=0,
    connect_timeout_s=5.0,
    statement_timeout_ms=30000,
)
_MILVUS_HNSW_PARAMS: tuple[tuple[str, int | float | str], ...] = (  # HNSW 参数
    ("M", 16),
    ("efConstruction", 200),
)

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


def _tdengine_bootstrap_ddl(database_name: str) -> tuple[str, ...]:
    """生成 TDengine 独立时序库的幂等建库与双超级表 DDL 语句。

    Args: database_name。
    """
    quoted_db = quote_tdengine_ident(database_name)
    point_stable = quote_tdengine_ident(TDENGINE_POINT_HISTORY_STABLE)
    dataset_stable = quote_tdengine_ident(TDENGINE_DATASET_RECORDS_STABLE)
    return (
        f"CREATE DATABASE IF NOT EXISTS {quoted_db} {_TDENGINE_DB_OPTIONS}",
        f"""
        CREATE STABLE IF NOT EXISTS {quoted_db}.{point_stable} (
            `ts` TIMESTAMP,
            `value_num` DOUBLE,
            `value_text` VARCHAR(65000),
            `quality` VARCHAR(16)
        ) TAGS (
            `source_id` VARCHAR(36),
            `point_code` NCHAR(512)
        )
        """,
        f"""
        CREATE STABLE IF NOT EXISTS {quoted_db}.{dataset_stable} (
            `ts` TIMESTAMP,
            `row_id` VARCHAR(36) PRIMARY KEY,
            `payload` VARBINARY(64000),
            `has_overrides` BOOL,
            `source` VARCHAR(16),
            `created_by` VARCHAR(128),
            `created_by_name` NCHAR(128),
            `created_at` TIMESTAMP,
            `updated_at` TIMESTAMP
        ) TAGS (
            `table_id` VARCHAR(36)
        )
        """,
    )


async def _wait_tdengine_ready(
    client: AsyncTdengineClient, *, timeout_s: float
) -> None:
    """在限定时间内循环探测 TDengine 节点连通性，超时则抛出运行期异常。

    Args: client, timeout_s。
    """
    deadline_s = asyncio.get_running_loop().time() + max(timeout_s, 0.05)
    while asyncio.get_running_loop().time() < deadline_s:
        if await client.ping():
            return
        remaining_s = deadline_s - asyncio.get_running_loop().time()
        if remaining_s > 0:
            await asyncio.sleep(min(1.0, remaining_s))
    raise RuntimeError("独立时序库未就绪，初始化等待已超时")


async def bootstrap_tdengine_tier(
    endpoint: TimeSeriesEndpoint,
    *,
    wait_timeout_s: float = 30.0,
) -> None:
    """等待 TDengine 节点就绪并幂等初始化目标库及点位与台账两张超级表。

    Args: endpoint, wait_timeout_s。
    """
    statements = _tdengine_bootstrap_ddl(endpoint.database)
    root_endpoint = replace(endpoint, database="")
    dsn = TdengineAdapter().build_async_url(root_endpoint)
    client = AsyncTdengineClient(dsn=dsn, profile=_TDENGINE_BOOTSTRAP_PROFILE)
    try:
        await _wait_tdengine_ready(client, timeout_s=wait_timeout_s)
        for sql in statements:
            await client.execute(sql)
    finally:
        await client.dispose()


async def bootstrap_timeseries_tier(
    engine_name: str,
    endpoint: TimeSeriesEndpoint,
    *,
    wait_timeout_s: float = 30.0,
) -> None:
    """等待并初始化独立时序库的超表、超级表与存储策略。

    Args: engine_name, endpoint, wait_timeout_s。
    """
    adapter = get_timeseries_adapter(engine_name)
    if adapter.name == "tdengine":
        await bootstrap_tdengine_tier(endpoint, wait_timeout_s=wait_timeout_s)
        return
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


def _validate_milvus_dimensions(dimensions: int) -> int:
    """校验 Milvus 集合向量维度位于引擎允许区间内。Args: dimensions。"""
    resolved = int(dimensions)
    if resolved < 1 or resolved > MILVUS_CAPABILITIES.max_dimensions:
        raise ValueError(
            f"Milvus 向量维度超出范围：{resolved}（允许 1.."
            f"{MILVUS_CAPABILITIES.max_dimensions}）"
        )
    return resolved


def _milvus_point_meta_spec() -> MilvusCollectionSpec:
    """构建平台点位嵌入元数据集合规格。"""
    return MilvusCollectionSpec(
        name="dt_point_embedding_meta",
        fields=(
            MilvusFieldSpec(
                "point_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("source_id", "VarChar", max_length=36),
            MilvusFieldSpec("content_hash", "VarChar", max_length=64),
            MilvusFieldSpec("model_signature", "VarChar", max_length=128),
            MilvusFieldSpec("has_embedding", "Bool"),
            MilvusFieldSpec("dimensions", "Int64"),
            MilvusFieldSpec("updated_at_us", "Int64"),
            MilvusFieldSpec("dummy_vec", "FloatVector", dim=2),
        ),
        indexes=(
            MilvusIndexSpec("dummy_vec", "idx_point_meta_vec", "FLAT", "IP"),
            MilvusIndexSpec(
                "model_signature", "idx_point_meta_sig", "INVERTED"
            ),
            MilvusIndexSpec("source_id", "idx_point_meta_source", "INVERTED"),
            MilvusIndexSpec(
                "has_embedding", "idx_point_meta_has_emb", "INVERTED"
            ),
        ),
    )


def _milvus_point_embedding_spec(dimensions: int) -> MilvusCollectionSpec:
    """构建指定维度的平台点位向量集合规格。Args: dimensions。"""
    dim = _validate_milvus_dimensions(dimensions)
    return MilvusCollectionSpec(
        name=f"dt_point_embeddings_{dim}",
        fields=(
            MilvusFieldSpec(
                "point_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("source_id", "VarChar", max_length=36),
            MilvusFieldSpec("model_signature", "VarChar", max_length=128),
            MilvusFieldSpec("content_hash", "VarChar", max_length=64),
            MilvusFieldSpec("embedding", "FloatVector", dim=dim),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding",
                "idx_point_emb_hnsw",
                "HNSW",
                "IP",
                _MILVUS_HNSW_PARAMS,
            ),
            MilvusIndexSpec("model_signature", "idx_point_emb_sig", "INVERTED"),
            MilvusIndexSpec("source_id", "idx_point_emb_source", "INVERTED"),
        ),
    )


def _milvus_kb_chunk_spec(dim: int) -> MilvusCollectionSpec:
    """构建指定维度的知识库分块向量集合规格。Args: dim。"""
    return MilvusCollectionSpec(
        name=f"dt_kb_chunk_embeddings_{dim}",
        fields=(
            MilvusFieldSpec(
                "chunk_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("base_id", "VarChar", max_length=36),
            MilvusFieldSpec("embedding_model", "VarChar", max_length=128),
            MilvusFieldSpec("updated_at_us", "Int64"),
            MilvusFieldSpec("embedding", "FloatVector", dim=dim),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding",
                "idx_kb_chunk_hnsw",
                "HNSW",
                "COSINE",
                _MILVUS_HNSW_PARAMS,
            ),
            MilvusIndexSpec("base_id", "idx_kb_chunk_base", "INVERTED"),
            MilvusIndexSpec(
                "embedding_model", "idx_kb_chunk_model", "INVERTED"
            ),
        ),
    )


def _milvus_kb_generation_spec(dim: int) -> MilvusCollectionSpec:
    """构建指定维度的知识库代次向量集合规格。Args: dim。"""
    return MilvusCollectionSpec(
        name=f"dt_kb_generation_embeddings_{dim}",
        fields=(
            MilvusFieldSpec(
                "entry_id", "VarChar", is_primary=True, max_length=73
            ),
            MilvusFieldSpec("generation_id", "VarChar", max_length=36),
            MilvusFieldSpec("chunk_id", "VarChar", max_length=36),
            MilvusFieldSpec("embedding", "FloatVector", dim=dim),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding",
                "idx_kb_gen_hnsw",
                "HNSW",
                "COSINE",
                _MILVUS_HNSW_PARAMS,
            ),
            MilvusIndexSpec("generation_id", "idx_kb_gen_id", "INVERTED"),
            MilvusIndexSpec("chunk_id", "idx_kb_gen_chunk", "INVERTED"),
        ),
    )


def _milvus_kb_ingest_spec(dim: int) -> MilvusCollectionSpec:
    """构建指定维度的知识库摄取暂存向量集合规格。Args: dim。"""
    return MilvusCollectionSpec(
        name=f"dt_kb_ingest_vectors_{dim}",
        fields=(
            MilvusFieldSpec(
                "entry_id", "VarChar", is_primary=True, max_length=96
            ),
            MilvusFieldSpec("document_id", "VarChar", max_length=36),
            MilvusFieldSpec("attempt", "VarChar", max_length=36),
            MilvusFieldSpec("ordinal", "Int64"),
            MilvusFieldSpec("created_at_us", "Int64"),
            MilvusFieldSpec("embedding", "FloatVector", dim=dim),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding", "idx_kb_ingest_flat", "FLAT", "COSINE"
            ),
            MilvusIndexSpec("document_id", "idx_kb_ingest_doc", "INVERTED"),
            MilvusIndexSpec("attempt", "idx_kb_ingest_attempt", "INVERTED"),
        ),
    )


def _milvus_kb_specs(dimensions: int) -> tuple[MilvusCollectionSpec, ...]:
    """构建指定维度的知识库三类集合规格元组。Args: dimensions。"""
    dim = _validate_milvus_dimensions(dimensions)
    return (
        _milvus_kb_chunk_spec(dim),
        _milvus_kb_generation_spec(dim),
        _milvus_kb_ingest_spec(dim),
    )


async def _wait_milvus_ready(
    client: AsyncMilvusClient, *, timeout_s: float
) -> None:
    """在限定时间内循环探测 Milvus 节点连通性，超时则抛出运行期异常。

    Args: client, timeout_s。
    """
    deadline_s = asyncio.get_running_loop().time() + max(timeout_s, 0.05)
    while asyncio.get_running_loop().time() < deadline_s:
        if await client.ping():
            return
        remaining_s = deadline_s - asyncio.get_running_loop().time()
        if remaining_s > 0:
            await asyncio.sleep(min(1.0, remaining_s))
    raise RuntimeError("独立向量库未就绪，初始化等待已超时")


async def bootstrap_milvus_tier(
    endpoint: VectorEndpoint,
    *,
    embedding_dimensions: int = 1024,
    include_knowledge: bool = True,
    wait_timeout_s: float = 30.0,
) -> None:
    """等待 Milvus 节点就绪并幂等初始化目标库及平台与知识库初始维度集合。

    Args: endpoint, embedding_dimensions, include_knowledge, wait_timeout_s。
    """
    validate_milvus_ident(endpoint.database)
    specs: list[MilvusCollectionSpec] = [
        _milvus_point_meta_spec(),
        _milvus_point_embedding_spec(embedding_dimensions),
    ]
    if include_knowledge:
        specs.extend(_milvus_kb_specs(embedding_dimensions))

    adapter = MilvusAdapter()
    root_dsn = adapter.build_async_url(replace(endpoint, database=""))
    root_client = AsyncMilvusClient(
        dsn=root_dsn, profile=_MILVUS_BOOTSTRAP_PROFILE
    )
    try:
        await _wait_milvus_ready(root_client, timeout_s=wait_timeout_s)
        await root_client.ensure_database(endpoint.database)
    finally:
        await root_client.dispose()

    db_client = AsyncMilvusClient(
        dsn=adapter.build_async_url(endpoint),
        profile=_MILVUS_BOOTSTRAP_PROFILE,
    )
    try:
        for spec in specs:
            await db_client.ensure_collection(spec)
    finally:
        await db_client.dispose()


async def bootstrap_vector_tier(
    engine_name: str,
    endpoint: VectorEndpoint,
    *,
    embedding_dimensions: int = 1024,
    include_knowledge: bool = True,
    wait_timeout_s: float = 30.0,
) -> None:
    """等待并初始化独立向量库的向量表、集合与索引结构。

    Args: engine_name, endpoint, embedding_dimensions, include_knowledge,
        wait_timeout_s。
    """
    adapter = get_vector_adapter(engine_name)
    if adapter.name == "milvus":
        await bootstrap_milvus_tier(
            endpoint,
            embedding_dimensions=embedding_dimensions,
            include_knowledge=include_knowledge,
            wait_timeout_s=wait_timeout_s,
        )
        return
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

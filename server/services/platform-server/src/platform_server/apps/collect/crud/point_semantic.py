"""点位语义索引的数据读写与检索查询。"""

import hashlib
import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TypedDict

from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as DatabaseTimeoutError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import (
    AsyncMilvusClient,
    DbErrorKind,
    MilvusError,
    MilvusErrorKind,
    classify_db_error,
    dialect_name_of,
    upsert_do_nothing,
)
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from platform_server.apps.collect.crud import (
    point_semantic_milvus as milvus_io,
)
from platform_server.apps.collect.crud import point_semantic_split as split_io
from platform_server.apps.collect.crud import (
    point_semantic_split_search as split_search_io,
)
from platform_server.apps.collect.errors import PointSearchTimedOut
from platform_server.apps.collect.models import (
    CollectPoint,
    CollectPointEmbedding,
    CollectPointEmbeddingState,
)

BATCH_SIZE = 32  # 待嵌入点位批处理大小
CANDIDATE_LIMIT = 40  # 单路召回候选上限
MIN_SEMANTIC_SIMILARITY = 0.58  # 纯语义通道最低余弦相似度阈值
MAX_NATIVE_VECTOR_DIMENSIONS = 16000  # 原生向量检索最大维度
MAX_QUERY_TOKENS = 8  # 查询分词数量上限
_TOKEN_SPLIT = re.compile(r"[\s,，、;；/|]+")  # 查询分词分隔正则

# 点位语义索引公共目录查询
_CATALOG = """
WITH labelled AS (
 SELECT p.id, p.source_id, p.code, p.name, p.description, p.unit,
        s.name AS source_name, s.protocol AS source_protocol, s.is_enabled,
        p.source_id::text || ':' || p.code AS node_key,
        concat_ws(E'\\n', p.code, p.name, p.description, s.name,
 s.description, p.unit, s.protocol,
 CASE s.protocol WHEN 'modbus_tcp' THEN 'PLC Modbus TCP'
 WHEN 's7' THEN 'PLC Siemens S7'
 WHEN 'opcua' THEN 'OPC UA' WHEN 'http' THEN 'HTTP API' END) AS content
 FROM platform.collect_points p
 JOIN platform.collect_sources s ON s.id = p.source_id
), catalog AS (
 SELECT labelled.*, md5(labelled.content) AS content_hash FROM labelled
)
"""

_PENDING = text(  # 待生成或待重试的点位查询
    "".join(
        (
            _CATALOG,
            """
SELECT c.id, c.content_hash, c.content, e.model_signature
FROM catalog c LEFT JOIN platform.collect_point_embeddings e ON e.point_id
 = c.id
WHERE (e.point_id IS NULL OR e.content_hash <> c.content_hash
 OR e.model_signature <> :signature OR e.embedding IS NULL)
 AND (e.updated_at IS NULL OR e.content_hash <> c.content_hash
 OR e.model_signature <> :signature OR e.embedding IS NOT NULL
 OR e.updated_at < now() - interval '60 seconds')
ORDER BY e.updated_at NULLS FIRST, c.id LIMIT :limit
""",
        )
    )
)

_SAVE = text(  # 写入点位向量的更新语句
    "".join(
        (
            _CATALOG,
            """
INSERT INTO platform.collect_point_embeddings (point_id, content_hash,
 model_signature, embedding)
SELECT id, content_hash, :signature, CAST(:embedding AS double precision[])
FROM catalog WHERE id = :point_id AND content_hash = :content_hash
ON CONFLICT (point_id) DO UPDATE SET content_hash = EXCLUDED.content_hash,
 model_signature = EXCLUDED.model_signature, embedding =
 EXCLUDED.embedding, updated_at = now()
WHERE (platform.collect_point_embeddings.model_signature
 = EXCLUDED.model_signature
 OR platform.collect_point_embeddings.model_signature = :previous_signature)
 AND (EXCLUDED.embedding IS NOT NULL
 OR platform.collect_point_embeddings.embedding IS NULL
 OR platform.collect_point_embeddings.content_hash <> EXCLUDED.content_hash)
""",
        )
    )
)

# 词法匹配子查询模板
_LEXICAL_MATCH_SQL = """
lexical_hits AS (
 SELECT id, lower(code) = :query_lower AS is_exact,
        (strpos(lower_content, :query_lower) > 0
         OR (:compact_query <> ''
             AND strpos(lower_content, :compact_query) > 0)) AS is_phrase,
        CASE WHEN cardinality(CAST(:tokens AS text[])) > 1 THEN (
         SELECT count(*) FROM unnest(CAST(:tokens AS text[])) AS tok
         WHERE strpos(lower_content, tok) > 0
        ) WHEN strpos(lower_content, :query_lower) > 0 THEN 1 ELSE 0
        END AS hit_tokens,
        cardinality(CAST(:tokens AS text[])) AS total_tokens,
        length(name) AS name_len
 FROM {source_cte}
), lexical AS (
 SELECT id,
        (is_exact OR is_phrase
         OR (total_tokens > 0 AND hit_tokens = total_tokens)) AS is_full,
        row_number() OVER (
         ORDER BY is_exact DESC, is_phrase DESC, hit_tokens DESC,
                  name_len ASC, id ASC
        ) AS rank
 FROM lexical_hits
 WHERE is_exact OR is_phrase
    OR (total_tokens > 0 AND hit_tokens >= CASE
         WHEN total_tokens <= 2 THEN total_tokens
         ELSE GREATEST(2, (total_tokens + 1) / 2)
        END)
 ORDER BY rank LIMIT :candidates
)
"""

_KEYWORD_SEARCH = text(  # 仅词法通道的点位检索查询
    "".join(
        (
            _CATALOG,
            """
, scoped AS (
 SELECT id, source_id, node_key, code, name, description, unit, source_name,
        source_protocol, is_enabled, lower(content) AS lower_content
 FROM catalog
 WHERE CAST(:source_id AS uuid) IS NULL
    OR source_id = CAST(:source_id AS uuid)
), """,
            _LEXICAL_MATCH_SQL.format(source_cte="scoped"),
            """, ranked AS (
 SELECT s.id, s.source_id, s.node_key, s.code, s.name, s.description, s.unit,
        s.source_name, s.source_protocol, s.is_enabled,
        (lower(s.code) = :query_lower) AS is_exact, l.rank
 FROM lexical l JOIN scoped s ON s.id = l.id
)
SELECT id, source_id, node_key, code, name, description, unit, source_name,
       source_protocol, is_enabled, is_exact, 1.0 / (60 + rank) AS score
FROM ranked ORDER BY rank LIMIT :limit
""",
        )
    )
)

_SEARCH_SQL = "".join(  # 词法与语义混合检索查询模板
    (
        _CATALOG,
        """
, current_points AS (
 SELECT c.*, lower(c.content) AS lower_content, e.embedding,
        (e.content_hash = c.content_hash AND e.model_signature = :signature
 AND e.embedding IS NOT NULL) AS is_indexed
 FROM catalog c LEFT JOIN platform.collect_point_embeddings e ON e.point_id
 = c.id
 WHERE CAST(:source_id AS uuid) IS NULL OR c.source_id = CAST(:source_id AS
 uuid)
), """,
        _LEXICAL_MATCH_SQL.format(source_cte="current_points"),
        """
, scored AS MATERIALIZED (
 SELECT id, CASE WHEN is_indexed
 AND cardinality(embedding) = cardinality(CAST(:probe AS double precision[]))
 THEN {similarity} END AS similarity
 FROM current_points WHERE CAST(:probe AS double precision[]) IS NOT NULL
), semantic AS (
 SELECT id, row_number() OVER (ORDER BY similarity DESC, id) AS rank
 FROM scored WHERE similarity >= :min_similarity
 ORDER BY rank LIMIT :candidates
), ranked AS (
 SELECT id, sum(weight / (60 + rank)) AS score FROM (
  SELECT id, rank, CASE WHEN is_full THEN 2.5 ELSE 1.0 END AS weight
  FROM lexical
  UNION ALL
  SELECT id, rank, 1.0 AS weight FROM semantic
 ) both_lanes GROUP BY id
)
SELECT c.id, c.source_id, c.node_key, c.code, c.name, c.description, c.unit,
 c.source_name, c.source_protocol, c.is_enabled,
 (lower(c.code) = :query_lower) AS is_exact,
 r.score, (SELECT count(*) FROM current_points WHERE NOT
 coalesce(is_indexed, false)) AS pending_count
FROM ranked r JOIN current_points c ON c.id = r.id
ORDER BY is_exact DESC, r.score DESC, c.id LIMIT :limit
""",
    )
)

# 数组点积混合检索查询
_SEARCH = text(_SEARCH_SQL.format(similarity="""
(SELECT sum(a * b) FROM unnest(embedding,
 CAST(:probe AS double precision[])) AS values(a,b))
"""))
# 原生向量混合检索查询
_VECTOR_SEARCH = text(_SEARCH_SQL.format(similarity="""
-(CAST(embedding AS vector) <#>
 CAST(CAST(:probe AS double precision[]) AS vector))
"""))
# 临时启用向量扩展搜索路径查询
_VECTOR_PATH = text("""
WITH previous AS MATERIALIZED (
 SELECT current_setting('search_path') AS path
)
SELECT previous.path, set_config('search_path',
 quote_ident(namespace.nspname) || ',' || previous.path, true)
FROM pg_extension extension
JOIN pg_namespace namespace ON namespace.oid = extension.extnamespace
CROSS JOIN previous
WHERE extension.extname = 'vector'
AND has_schema_privilege(namespace.oid, 'USAGE')
""")
# 恢复会话搜索路径语句
_RESTORE_PATH = text("SELECT set_config('search_path', :path, true)")

_PENDING_COUNT = text(  # 待建向量点位计数查询
    "".join(
        (
            _CATALOG,
            """
SELECT count(*) FROM catalog c LEFT JOIN platform.collect_point_embeddings
 e ON e.point_id = c.id
WHERE (CAST(:source_id AS uuid) IS NULL OR c.source_id = CAST(:source_id AS
 uuid))
AND (e.point_id IS NULL OR e.content_hash <> c.content_hash OR
 e.model_signature <> :signature OR e.embedding IS NULL)
""",
        )
    )
)

_INDEX_STATS = text(  # 点位向量索引状态统计查询
    "".join(
        (
            _CATALOG,
            """
SELECT count(*) AS total_points,
 count(*) FILTER (
  WHERE CAST(:target_signature AS text) IS NOT NULL
   AND e.model_signature = CAST(:target_signature AS text)
   AND e.content_hash = c.content_hash
   AND e.embedding IS NOT NULL
 ) AS indexed_points,
 count(*) FILTER (
  WHERE CAST(:target_signature AS text) IS NOT NULL
   AND e.model_signature = CAST(:target_signature AS text)
   AND e.content_hash = c.content_hash
   AND e.embedding IS NULL
 ) AS failed_points,
 count(*) FILTER (
  WHERE CAST(:active_signature AS text) IS NOT NULL
   AND e.model_signature = CAST(:active_signature AS text)
   AND e.content_hash = c.content_hash
   AND e.embedding IS NOT NULL
 ) AS active_indexed_points,
 max(e.updated_at) FILTER (
  WHERE CAST(:target_signature AS text) IS NOT NULL
   AND e.model_signature = CAST(:target_signature AS text)
   AND e.embedding IS NOT NULL
 ) AS last_indexed_at
FROM catalog c LEFT JOIN platform.collect_point_embeddings e
 ON e.point_id = c.id
""",
        )
    )
)

# 现存占比最高向量签名查询
_DOMINANT_SIGNATURE = text("""
SELECT e.model_signature
FROM platform.collect_point_embeddings e
JOIN platform.collect_points p ON p.id = e.point_id
WHERE e.embedding IS NOT NULL
GROUP BY e.model_signature
ORDER BY count(*) DESC, max(e.updated_at) DESC
LIMIT 1
""")

# 初始化点位嵌入状态行语句
_ENSURE_STATE = text("""
INSERT INTO platform.collect_point_embedding_states (id, scope)
VALUES (:id, 'default')
ON CONFLICT (scope) DO NOTHING
""")

# 重置失败点位重试冷却语句
_RESET_FAILED_COOLDOWN = text("""
UPDATE platform.collect_point_embeddings
SET updated_at = now() - interval '120 seconds'
WHERE model_signature = :signature AND embedding IS NULL
""")


@dataclass(frozen=True)
class PendingPoint:
    """待嵌入的点位文本快照。"""

    point_id: uuid.UUID
    content_hash: str
    content: str
    previous_signature: str | None = None


class PointSearchParameters(TypedDict):
    """点位混合召回的查询参数。"""

    query: str
    source_id: uuid.UUID | None
    limit: int
    signature: str | None
    probe: list[float] | None


@dataclass(frozen=True)
class PointIndexStats:
    """点位语义向量的索引统计。"""

    total_points: int
    indexed_points: int
    pending_points: int
    failed_points: int
    active_indexed_points: int
    last_indexed_at: datetime | None


def storage_signature(active_signature: str, rebuild_epoch: int) -> str:
    """按重建代次派生向量存储签名。

    Args: active_signature, rebuild_epoch。
    """
    if rebuild_epoch <= 0:
        return active_signature
    raw = f"{active_signature}:rebuild:{rebuild_epoch}"
    return hashlib.sha256(raw.encode()).hexdigest()


async def read_state(
    session: AsyncSession,
) -> CollectPointEmbeddingState | None:
    """读取点位嵌入空间状态，未初始化返回 None。Args: session。"""
    statement = select(CollectPointEmbeddingState).where(
        CollectPointEmbeddingState.scope == "default"
    )
    return (await session.execute(statement)).scalar_one_or_none()


async def lock_or_create_state(
    session: AsyncSession,
) -> CollectPointEmbeddingState:
    """确保并加锁获取点位嵌入状态单行。Args: session。"""
    await upsert_do_nothing(
        session,
        CollectPointEmbeddingState,
        {"id": uuid7(), "scope": "default"},
        index_elements=[CollectPointEmbeddingState.scope],
    )
    statement = (
        select(CollectPointEmbeddingState)
        .where(CollectPointEmbeddingState.scope == "default")
        .with_for_update()
    )
    return (await session.execute(statement)).scalar_one()


def _use_split(
    session: AsyncSession, vector_session: AsyncSession | None
) -> bool:
    """判断是否应走跨库或非 PostgreSQL 兼容点位向量路径。

    Args: session, vector_session。
    """
    if vector_session is not None and vector_session is not session:
        return True
    return dialect_name_of(session) != "postgresql"


async def dominant_vector_signature(
    session: AsyncSession,
    *,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> str | None:
    """返回现存有效向量占比最高的模型签名。

    Args: session, vector_session, vector_client。
    """
    if vector_client is not None:
        return await milvus_io.milvus_dominant_signature(session, vector_client)
    if _use_split(session, vector_session):
        return await split_io.split_dominant_signature(
            session, vector_session or session
        )
    stmt = (
        select(CollectPointEmbedding.model_signature)
        .join(CollectPoint, CollectPoint.id == CollectPointEmbedding.point_id)
        .where(CollectPointEmbedding.embedding.is_not(None))
        .group_by(CollectPointEmbedding.model_signature)
        .order_by(
            func.count().desc(),
            func.max(CollectPointEmbedding.updated_at).desc(),
        )
        .limit(1)
    )
    found = await session.scalar(stmt)
    return str(found) if found is not None else None


async def index_stats(
    session: AsyncSession,
    *,
    target_signature: str | None,
    active_signature: str | None,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> PointIndexStats:
    """统计点位向量在目标与当前空间下的进度。

    Args: session, target_signature, active_signature, vector_session,
        vector_client。
    """
    if vector_client is not None:
        total, indexed, failed, active_indexed, last_indexed_at = (
            await milvus_io.milvus_index_stats(
                session,
                vector_client,
                target_signature=target_signature,
                active_signature=active_signature,
            )
        )
        return PointIndexStats(
            total_points=total,
            indexed_points=indexed,
            pending_points=max(0, total - indexed),
            failed_points=failed,
            active_indexed_points=active_indexed,
            last_indexed_at=last_indexed_at,
        )
    if _use_split(session, vector_session):
        total, indexed, failed, active_indexed, last_indexed_at = (
            await split_io.split_index_stats(
                session,
                vector_session or session,
                target_signature=target_signature,
                active_signature=active_signature,
            )
        )
        return PointIndexStats(
            total_points=total,
            indexed_points=indexed,
            pending_points=max(0, total - indexed),
            failed_points=failed,
            active_indexed_points=active_indexed,
            last_indexed_at=last_indexed_at,
        )
    row = (
        (
            await session.execute(
                _INDEX_STATS,
                {
                    "target_signature": target_signature,
                    "active_signature": active_signature,
                },
            )
        )
        .mappings()
        .one()
    )
    total = int(row["total_points"] or 0)
    indexed = int(row["indexed_points"] or 0)
    failed = int(row["failed_points"] or 0)
    active_indexed = int(row["active_indexed_points"] or 0)
    return PointIndexStats(
        total_points=total,
        indexed_points=indexed,
        pending_points=max(0, total - indexed),
        failed_points=failed,
        active_indexed_points=active_indexed,
        last_indexed_at=row["last_indexed_at"],
    )


async def reset_failed_cooldown(
    session: AsyncSession,
    signature: str,
    *,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> int:
    """重置失败点位的重试冷却时间。

    Args: session, signature, vector_session, vector_client。
    """
    if vector_client is not None:
        return await milvus_io.milvus_reset_failed_cooldown(
            vector_client, signature
        )
    target = vector_session or session
    result = await target.execute(
        update(CollectPointEmbedding)
        .where(
            CollectPointEmbedding.model_signature == signature,
            CollectPointEmbedding.embedding.is_(None),
        )
        .values(updated_at=utcnow() - timedelta(seconds=120))
    )
    return int(getattr(result, "rowcount", 0) or 0)


async def pending(
    session: AsyncSession,
    signature: str,
    *,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> list[PendingPoint]:
    """获取一批待嵌入的点位。

    Args: session, signature, vector_session, vector_client。
    """
    if vector_client is not None:
        items = await milvus_io.milvus_pending(
            session, vector_client, signature, BATCH_SIZE
        )
        return [
            PendingPoint(point_id, content_hash, content, previous_signature)
            for point_id, content_hash, content, previous_signature in items
        ]
    if _use_split(session, vector_session):
        items = await split_io.split_pending(
            session, vector_session or session, signature, BATCH_SIZE
        )
        return [
            PendingPoint(point_id, content_hash, content, previous_signature)
            for point_id, content_hash, content, previous_signature in items
        ]
    rows = await session.execute(
        _PENDING, {"signature": signature, "limit": BATCH_SIZE}
    )
    return [
        PendingPoint(row.id, row.content_hash, row.content, row.model_signature)
        for row in rows
    ]


async def save(
    session: AsyncSession,
    item: PendingPoint,
    signature: str,
    vector: list[float] | None,
    *,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> None:
    """写入单个点位的嵌入结果。

    Args: session, item, signature, vector, vector_session, vector_client。
    """
    await save_many(
        session,
        [item],
        signature,
        [vector],
        vector_session=vector_session,
        vector_client=vector_client,
    )


async def save_many(
    session: AsyncSession,
    items: Sequence[PendingPoint],
    signature: str,
    vectors: Sequence[list[float] | None],
    *,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> None:
    """批量写入点位嵌入结果。

    Args: session, items, signature, vectors, vector_session, vector_client。
    """
    if not items:
        return
    if vector_client is not None:
        await milvus_io.milvus_save_many(
            session,
            vector_client,
            [
                (item.point_id, item.content_hash, item.previous_signature)
                for item in items
            ],
            signature,
            vectors,
        )
        return
    if _use_split(session, vector_session):
        await split_io.split_save_many(
            session,
            vector_session or session,
            [
                (item.point_id, item.content_hash, item.previous_signature)
                for item in items
            ],
            signature,
            vectors,
        )
        return
    await session.execute(
        _SAVE,
        [
            {
                "point_id": item.point_id,
                "previous_signature": item.previous_signature,
                "content_hash": item.content_hash,
                "signature": signature,
                "embedding": vector,
            }
            for item, vector in zip(items, vectors, strict=True)
        ],
    )


async def search(
    session: AsyncSession,
    parameters: PointSearchParameters,
    *,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> tuple[list[dict[str, object]], int]:
    """执行点位精确、词法与语义混合召回。

    Args: session, parameters, vector_session, vector_client。
    """
    try:
        return await _search(
            session,
            parameters,
            vector_session=vector_session,
            vector_client=vector_client,
        )
    except MilvusError as error:
        if error.kind is not MilvusErrorKind.TIMEOUT:
            raise
        raise PointSearchTimedOut("点位搜索超时，请缩小范围后重试") from error
    except DBAPIError as error:
        if classify_db_error(error).kind != DbErrorKind.STATEMENT_TIMEOUT:
            raise
        raise PointSearchTimedOut("点位搜索超时，请缩小范围后重试") from error
    except (TimeoutError, DatabaseTimeoutError) as error:
        raise PointSearchTimedOut("点位搜索超时，请缩小范围后重试") from error


def tokenize_query(query: str) -> tuple[str, str, list[str]]:
    """提取去重小写查询分词与去空格短语。Args: query。"""
    normalized = query.strip().lower()
    compact = re.sub(r"\s+", "", normalized)
    tokens: list[str] = []
    for part in _TOKEN_SPLIT.split(normalized):
        if part and part not in tokens:
            tokens.append(part)
            if len(tokens) >= MAX_QUERY_TOKENS:
                break
    return normalized, compact, tokens


def _search_bindings(parameters: PointSearchParameters) -> dict[str, object]:
    """补充词法分词检索绑定参数。Args: parameters。"""
    query_lower, compact_query, tokens = tokenize_query(parameters["query"])
    return {
        **parameters,
        "query_lower": query_lower,
        "compact_query": compact_query,
        "tokens": tokens,
        "candidates": max(CANDIDATE_LIMIT, parameters["limit"]),
        "min_similarity": MIN_SEMANTIC_SIMILARITY,
    }


async def _search(
    session: AsyncSession,
    parameters: PointSearchParameters,
    *,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> tuple[list[dict[str, object]], int]:
    """按是否启用语义通道执行点位检索。

    Args: session, parameters, vector_session, vector_client。
    """
    if vector_client is not None:
        query_lower, compact_query, tokens = tokenize_query(parameters["query"])
        return await milvus_io.milvus_search(
            session,
            vector_client,
            query_lower=query_lower,
            compact_query=compact_query,
            tokens=tokens,
            parameters=dict(parameters),
        )
    if _use_split(session, vector_session):
        query_lower, compact_query, tokens = tokenize_query(parameters["query"])
        return await split_search_io.split_search(
            session,
            vector_session or session,
            query_lower=query_lower,
            compact_query=compact_query,
            tokens=tokens,
            parameters=dict(parameters),
        )
    bindings = _search_bindings(parameters)
    if parameters["signature"] is None:
        rows = await session.execute(_KEYWORD_SEARCH, bindings)
        return [dict(row) for row in rows.mappings()], 0
    probe = parameters["probe"]
    path = (
        await session.scalar(_VECTOR_PATH)
        if probe is not None and len(probe) <= MAX_NATIVE_VECTOR_DIMENSIONS
        else None
    )
    rows = await session.execute(
        _VECTOR_SEARCH if path is not None else _SEARCH,
        bindings,
    )
    found = [dict(row) for row in rows.mappings()]
    count = (
        found[0]["pending_count"]
        if found
        else await session.scalar(_PENDING_COUNT, parameters)
    )
    if path is not None:
        await session.execute(_RESTORE_PATH, {"path": path})
    return found, int(count or 0)

"""点位语义索引的 SQL 读写；所有外部值经绑定参数传递。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TypedDict

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.exc import TimeoutError as DatabaseTimeoutError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.collect.errors import PointSearchTimedOut

BATCH_SIZE = 32
CANDIDATE_LIMIT = 40
MAX_NATIVE_VECTOR_DIMENSIONS = 16000

# ⚠ 协议的人话标签逐个列：除 Modbus 外一律写成 OPC UA 会让 HTTP 点位被
# 「OPC UA」搜出来。content_hash 取 md5(content)，两处拼法不会各走各的
_CATALOG = """
WITH labelled AS (
 SELECT p.id, p.source_id, p.code, p.name, p.description, p.unit,
        s.name AS source_name, s.protocol AS source_protocol, s.is_enabled,
        p.source_id::text || ':' || p.code AS node_key,
        concat_ws(E'\\n', p.code, p.name, p.description, s.name,
 s.description, p.unit, s.protocol,
 CASE s.protocol WHEN 'modbus_tcp' THEN 'PLC Modbus TCP'
 WHEN 'opcua' THEN 'OPC UA' WHEN 'http' THEN 'HTTP API' END) AS content
 FROM platform.collect_points p
 JOIN platform.collect_sources s ON s.id = p.source_id
), catalog AS (
 SELECT labelled.*, md5(labelled.content) AS content_hash FROM labelled
)
"""

_PENDING = text(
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

# ⚠ 切换空间后，旧批次不能覆盖新签名，失败也不能清除同内容的有效向量。
_SAVE = text(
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

# 未启用语义检索时只访问业务表，保留与混合召回相同的词法排名。
_KEYWORD_SEARCH = text(
    "".join(
        (
            _CATALOG,
            """
, ranked AS (
 SELECT id, source_id, node_key, code, name, description, unit, source_name,
        source_protocol, is_enabled, lower(code) = lower(:query) AS is_exact,
        row_number() OVER (ORDER BY (lower(code) = lower(:query)) DESC,
 id) AS rank
 FROM catalog
 WHERE (CAST(:source_id AS uuid) IS NULL
        OR source_id = CAST(:source_id AS uuid))
   AND strpos(lower(content), lower(:query)) > 0
)
SELECT id, source_id, node_key, code, name, description, unit, source_name,
       source_protocol, is_enabled, is_exact, 1.0 / (60 + rank) AS score
FROM ranked ORDER BY rank LIMIT :limit
""",
        )
    )
)

_SEARCH_SQL = "".join(
    (
        _CATALOG,
        """
, current_points AS (
 SELECT c.*, e.embedding,
        (e.content_hash = c.content_hash AND e.model_signature = :signature
 AND e.embedding IS NOT NULL) AS is_indexed
 FROM catalog c LEFT JOIN platform.collect_point_embeddings e ON e.point_id
 = c.id
 WHERE CAST(:source_id AS uuid) IS NULL OR c.source_id = CAST(:source_id AS
 uuid)
), lexical AS (
 SELECT id, row_number() OVER (ORDER BY (lower(code) = lower(:query)) DESC,
 id) AS rank
 FROM current_points WHERE strpos(lower(content), lower(:query)) > 0
 ORDER BY rank LIMIT :candidates
), scored AS MATERIALIZED (
 SELECT id, CASE WHEN is_indexed
 AND cardinality(embedding) = cardinality(CAST(:probe AS double precision[]))
 THEN {similarity} END AS similarity
 FROM current_points WHERE CAST(:probe AS double precision[]) IS NOT NULL
), semantic AS (
 SELECT id, row_number() OVER (ORDER BY similarity DESC, id) AS rank
 FROM scored WHERE similarity >= 0.35
 ORDER BY rank LIMIT :candidates
), ranked AS (
 SELECT id, sum(1.0 / (60 + rank)) AS score FROM (
  SELECT * FROM lexical UNION ALL SELECT * FROM semantic
 ) both_lanes GROUP BY id
)
SELECT c.id, c.source_id, c.node_key, c.code, c.name, c.description, c.unit,
 c.source_name, c.source_protocol, c.is_enabled,
 (lower(c.code) = lower(:query)) AS is_exact,
 r.score, (SELECT count(*) FROM current_points WHERE NOT
 coalesce(is_indexed, false)) AS pending_count
FROM ranked r JOIN current_points c ON c.id = r.id
ORDER BY is_exact DESC, r.score DESC, c.id LIMIT :limit
""",
    )
)

_SEARCH = text(_SEARCH_SQL.format(similarity="""
(SELECT sum(a * b) FROM unnest(embedding,
 CAST(:probe AS double precision[])) AS values(a,b))
"""))
_VECTOR_SEARCH = text(_SEARCH_SQL.format(similarity="""
-(CAST(embedding AS vector) <#>
 CAST(CAST(:probe AS double precision[]) AS vector))
"""))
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
_RESTORE_PATH = text("SELECT set_config('search_path', :path, true)")

_PENDING_COUNT = text(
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


@dataclass(frozen=True)
class PendingPoint:
    """一份脱离事务的待嵌入文本。"""

    point_id: uuid.UUID
    content_hash: str
    content: str
    previous_signature: str | None = None


class PointSearchParameters(TypedDict):
    """点位混合召回的过滤条件与候选数量。"""

    query: str
    source_id: uuid.UUID | None
    limit: int
    signature: str | None
    probe: list[float] | None


async def pending(session: AsyncSession, signature: str) -> list[PendingPoint]:
    """取有界待处理批次。Args: session, signature。"""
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
) -> None:
    """只写仍与当前配置一致的结果。Args: session, item, signature, vector。"""
    await save_many(session, [item], signature, [vector])


async def save_many(
    session: AsyncSession,
    items: Sequence[PendingPoint],
    signature: str,
    vectors: Sequence[list[float] | None],
) -> None:
    """批量写入仍有效的嵌入结果。Args: session, items, signature, vectors。"""
    if not items:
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
    session: AsyncSession, parameters: PointSearchParameters
) -> tuple[list[dict[str, object]], int]:
    """合并精确、关键词和语义召回。Args: session, parameters。"""
    try:
        return await _search(session, parameters)
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) != "57014":
            raise
        raise PointSearchTimedOut("点位搜索超时，请缩小范围后重试") from error
    except (TimeoutError, DatabaseTimeoutError) as error:
        raise PointSearchTimedOut("点位搜索超时，请缩小范围后重试") from error


async def _search(
    session: AsyncSession, parameters: PointSearchParameters
) -> tuple[list[dict[str, object]], int]:
    if parameters["signature"] is None:
        rows = await session.execute(_KEYWORD_SEARCH, parameters)
        return [dict(row) for row in rows.mappings()], 0
    probe = parameters["probe"]
    path = (
        await session.scalar(_VECTOR_PATH)
        if probe is not None and len(probe) <= MAX_NATIVE_VECTOR_DIMENSIONS
        else None
    )
    rows = await session.execute(
        _VECTOR_SEARCH if path is not None else _SEARCH,
        {**parameters, "candidates": max(CANDIDATE_LIMIT, parameters["limit"])},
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

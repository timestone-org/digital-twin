"""提供基于 Milvus 2.5 的知识库分块向量写入与近邻检索实现。"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.crud.milvus_schema import (
    kb_chunk_collection,
    kb_chunk_collection_spec,
    kb_generation_collection,
    validate_kb_dimensions,
)
from knowledge_server.apps.knowledge.crud.session_route import (
    milvus_client_of,
)
from knowledge_server.apps.knowledge.services.indexing.pgvector import (
    VectorDimensionMismatch,
    filter_current_chunks,
)
from knowledge_server.apps.knowledge.services.indexing.ports import (
    Scored,
    VectorQuery,
    VectorRows,
    ranked,
)
from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    MilvusError,
    MilvusSearchOptions,
    datetime_to_us,
    milvus_eq_filter,
)
from lib.utils.timeutils import utcnow

MILVUS = "milvus"  # Milvus 向量索引标识

_OVERFETCH_FACTOR = 4  # 过采样放大倍数
_OVERFETCH_FLOOR = 40  # 单趟检索最小过采样条数
_OVERFETCH_CAP = 2000  # 单趟检索最大过采样条数
_EF_MIN = 256  # HNSW 检索最小候选队列深度
_EF_FACTOR = 4  # HNSW 候选深度相对批上限的倍数


def _require_milvus_client(session: AsyncSession) -> AsyncMilvusClient:
    """从会话上下文提取绑定的 Milvus 客户端，未绑定时抛出运行期异常。

    Args: session。
    """
    client = milvus_client_of(session)
    if client is None:
        raise RuntimeError("当前会话未绑定 Milvus 向量客户端")
    return client


def _ensure_dimension_in_range(width: int) -> int:
    """校验向量维度位于 Milvus 允许区间，否则抛出维度不匹配异常。

    Args: width。
    """
    try:
        return validate_kb_dimensions(width)
    except ValueError as error:
        raise VectorDimensionMismatch(
            f"Milvus 仅支持 1..{MILVUS_CAPABILITIES.max_dimensions} "
            f"维浮点向量，当前嵌入模型输出为 {width} 维"
        ) from error


def _parse_chunk_id(raw: object) -> uuid.UUID | None:
    """将检索命中的分块主键文本解析为 UUID，非法时返回空值。Args: raw。"""
    if not isinstance(raw, str):
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


@dataclass(frozen=True)
class MilvusVectorIndex:
    """基于 Milvus 的知识库分块向量写入与双阶段可见性过滤检索实现。"""

    name: str = MILVUS

    async def upsert(self, session: AsyncSession, rows: VectorRows) -> None:
        """校验维度并将一批分块向量幂等写入对应维度的 Milvus 集合。

        Args: session, rows。
        """
        if not rows.rows:
            return
        dim = _ensure_dimension_in_range(rows.dimensions)
        for _, vector in rows.rows:
            if len(vector) != dim:
                raise VectorDimensionMismatch(
                    f"目标写入维度为 {dim}，但分块向量实际长度为 {len(vector)}"
                )
        client = _require_milvus_client(session)
        spec = kb_chunk_collection_spec(dim)
        await client.ensure_collection(spec)
        now_us = datetime_to_us(utcnow())
        base_text = str(rows.base_id)
        payload: list[dict[str, object]] = [
            {
                "chunk_id": str(chunk_id),
                "base_id": base_text,
                "embedding_model": rows.model,
                "updated_at_us": now_us,
                "embedding": [float(component) for component in vector],
            }
            for chunk_id, vector in rows.rows
        ]
        await client.upsert(spec.name, payload)

    async def search(
        self, session: AsyncSession, query: VectorQuery
    ) -> list[Scored]:
        """在 Milvus 过采样召回候选并经关系库过滤当前非历史分块后排序返回。

        Args: session, query。
        """
        dim = _ensure_dimension_in_range(len(query.vector))
        if query.limit <= 0:
            return []
        client = _require_milvus_client(session)
        if query.generation_id is not None:
            collection = kb_generation_collection(dim)
            filter_expr = milvus_eq_filter(
                "generation_id", str(query.generation_id)
            )
        else:
            collection = kb_chunk_collection(dim)
            filter_expr = (
                f'{milvus_eq_filter("base_id", str(query.base_id))} and '
                f'{milvus_eq_filter("embedding_model", query.model_tag)}'
            )
        overfetch = min(
            max(query.limit * _OVERFETCH_FACTOR, _OVERFETCH_FLOOR),
            _OVERFETCH_CAP,
        )
        scored: list[Scored] = []
        for attempt in range(2):
            batch_limit = (
                overfetch
                if attempt == 0
                else min(overfetch * _OVERFETCH_FACTOR, _OVERFETCH_CAP)
            )
            options = MilvusSearchOptions(
                filter_expr=filter_expr,
                output_fields=("chunk_id",),
                metric_type="COSINE",
                search_params={"ef": max(_EF_MIN, batch_limit * _EF_FACTOR)},
            )
            try:
                hits = await client.search(
                    collection,
                    vector=query.vector,
                    anns_field="embedding",
                    limit=batch_limit,
                    options=options,
                )
            except MilvusError as error:
                if error.is_collection_not_found:
                    return []
                raise
            if not hits:
                return []
            candidates: list[tuple[uuid.UUID, float]] = []
            for hit in hits:
                chunk_id = _parse_chunk_id(hit.fields.get("chunk_id") or hit.id)
                if chunk_id is not None:
                    candidates.append((chunk_id, float(hit.score)))
            visible = await filter_current_chunks(
                session,
                query.base_id,
                [chunk_id for chunk_id, _ in candidates],
            )
            scored = [
                Scored(
                    chunk_id=chunk_id,
                    score=score,
                    why=f"向量近邻 {score:.3f}",
                )
                for chunk_id, score in candidates
                if chunk_id in visible
            ]
            if len(scored) >= query.limit or len(hits) < batch_limit:
                return ranked(scored, query.limit)
        return ranked(scored, query.limit)

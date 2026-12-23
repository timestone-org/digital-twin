"""提供基于 Milvus 2.5 的助手长期记忆向量写入、惰性补算与隔离检索能力。"""

from __future__ import annotations

import hashlib
import time
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import func, or_, select
from sqlalchemy.sql.elements import ColumnElement

from ai_assistant.apps.chat.models import KnowledgeChunk
from ai_assistant.apps.chat.models.knowledge import EMBEDDING_MODEL_MAX_LENGTH
from ai_assistant.apps.chat.services.memory.longterm import (
    MAX_BACKFILL,
    SessionFactory,
)
from ai_assistant.apps.chat.services.memory.ports import (
    Hit,
    Knowledge,
    Remembered,
    Scope,
    SearchReport,
)
from ai_assistant.llm import EmbeddingAdapter
from lib import vectors
from lib.db import (
    MILVUS_CAPABILITIES,
    AsyncMilvusClient,
    MilvusCollectionSpec,
    MilvusError,
    MilvusFieldSpec,
    MilvusIndexSpec,
    MilvusSearchHit,
    MilvusSearchOptions,
    datetime_to_us,
    milvus_eq_filter,
)
from lib.logging import get_logger
from lib.utils.ids import uuid7
from lib.utils.timeutils import utcnow
from llmcore.embedding_snapshot import EmbeddingBatch
from llmcore.ports import SnapshotEmbeddingAdapter

_logger = get_logger("assistant.memory")

ASSISTANT_MEMORY_PREFIX = (  # 助手长期记忆向量集合名前缀
    "dt_assistant_memory_embeddings_"
)
_HNSW_PARAMS: tuple[tuple[str, int | float | str], ...] = (  # HNSW 建图参数
    ("M", 16),
    ("efConstruction", 200),
)
_SEARCH_FACTOR = 2  # 近邻召回过采样倍数
_SEARCH_FLOOR = 20  # 近邻召回最小候选数
_SEARCH_CAP = 200  # 近邻召回最大候选数
_EF_MIN = 256  # HNSW 检索最小候选队列深度
_EF_FACTOR = 4  # HNSW 候选深度相对召回上限的倍数


def _validate_dimensions(dim: int) -> int:
    """校验助手长期记忆向量维度处于 Milvus 允许区间。Args: dim。"""
    if isinstance(dim, bool):
        raise ValueError("助手长期记忆向量维度不能为布尔值")
    resolved = int(dim)
    if resolved < 1 or resolved > MILVUS_CAPABILITIES.max_dimensions:
        raise ValueError(
            f"助手长期记忆 Milvus 向量维度超出范围：{resolved}"
            f"（允许 1..{MILVUS_CAPABILITIES.max_dimensions}）"
        )
    return resolved


def assistant_memory_collection(dim: int) -> str:
    """返回指定维度的助手长期记忆 Milvus 集合名。Args: dim。"""
    return f"{ASSISTANT_MEMORY_PREFIX}{_validate_dimensions(dim)}"


def assistant_memory_collection_spec(dim: int) -> MilvusCollectionSpec:
    """构建指定维度的助手长期记忆 Milvus 集合完整规格。Args: dim。"""
    validated = _validate_dimensions(dim)
    return MilvusCollectionSpec(
        name=assistant_memory_collection(validated),
        fields=(
            MilvusFieldSpec(
                "chunk_id", "VarChar", is_primary=True, max_length=36
            ),
            MilvusFieldSpec("scope", "VarChar", max_length=16),
            MilvusFieldSpec("owner_id", "VarChar", max_length=128),
            MilvusFieldSpec("embedding_space_id", "VarChar", max_length=128),
            MilvusFieldSpec("embedding_model", "VarChar", max_length=128),
            MilvusFieldSpec("embedding_checksum", "VarChar", max_length=64),
            MilvusFieldSpec("created_at_us", "Int64"),
            MilvusFieldSpec("embedding", "FloatVector", dim=validated),
        ),
        indexes=(
            MilvusIndexSpec(
                "embedding",
                "idx_asst_mem_hnsw",
                "HNSW",
                "COSINE",
                _HNSW_PARAMS,
            ),
            MilvusIndexSpec("scope", "idx_asst_mem_scope", "INVERTED"),
            MilvusIndexSpec("owner_id", "idx_asst_mem_owner", "INVERTED"),
            MilvusIndexSpec(
                "embedding_space_id", "idx_asst_mem_space", "INVERTED"
            ),
        ),
    )


def _model_label(model: str) -> str:
    """生成受字段长度约束的嵌入模型持久化标识。Args: model。"""
    if len(model) <= EMBEDDING_MODEL_MAX_LENGTH:
        return model
    return "sha256:" + hashlib.sha256(model.encode()).hexdigest()


def _unaligned_predicate(
    space_id: str, model_lbl: str, dim: int
) -> ColumnElement[bool]:
    """构造筛选与目标向量空间未对齐或含遗留字节向量行的条件表达式。

    Args: space_id, model_lbl, dim。
    """
    return or_(
        KnowledgeChunk.embedding_space_id.is_(None),
        KnowledgeChunk.embedding_space_id != space_id,
        KnowledgeChunk.embedding_model.is_(None),
        KnowledgeChunk.embedding_model != model_lbl,
        KnowledgeChunk.dimensions.is_(None),
        KnowledgeChunk.dimensions != dim,
        KnowledgeChunk.embedding_checksum.is_(None),
        KnowledgeChunk.embedding.is_not(None),
    )


def _holds_valid_bytea(
    row: KnowledgeChunk, *, space_id: str, model_lbl: str, dim: int
) -> bool:
    """判断关系记录是否持有与当前向量空间一致且校验通过的字节向量。

    Args: row, space_id, model_lbl, dim。
    """
    return (
        row.embedding is not None
        and row.embedding_space_id == space_id
        and row.embedding_model == model_lbl
        and row.dimensions == dim
        and row.embedding_checksum == hashlib.sha256(row.embedding).hexdigest()
    )


def _parse_chunk_uuid(raw: object) -> uuid.UUID | None:
    """安全解析命中的长期记忆分块主键。Args: raw。"""
    if not isinstance(raw, str):
        return None
    try:
        return uuid.UUID(raw)
    except ValueError:
        return None


@dataclass(frozen=True)
class _PreparedMemoryVector:
    """封装待写入 Milvus 与关系库同步更新的单条长期记忆向量载荷。"""

    row_id: uuid.UUID
    prior_embedding: bytes | None
    prior_checksum: str | None
    scope: str
    owner_id: str
    space_id: str
    model_lbl: str
    dimensions: int
    checksum: str
    created_at_us: int
    vector: list[float]

    def to_milvus_row(self) -> dict[str, object]:
        """转换为 Milvus 集合实体字典。"""
        return {
            "chunk_id": str(self.row_id),
            "scope": self.scope,
            "owner_id": self.owner_id,
            "embedding_space_id": self.space_id,
            "embedding_model": self.model_lbl,
            "embedding_checksum": self.checksum,
            "created_at_us": self.created_at_us,
            "embedding": self.vector,
        }


def _split_migration_candidates(
    candidates: Sequence[KnowledgeChunk],
    *,
    space_id: str,
    model_lbl: str,
    dim: int,
) -> tuple[list[_PreparedMemoryVector], list[KnowledgeChunk]]:
    """拆分可直接零模型开销迁移的历史字节向量行与需要重算嵌入的行。

    Args: candidates, space_id, model_lbl, dim。
    """
    migrated: list[_PreparedMemoryVector] = []
    needs_embed: list[KnowledgeChunk] = []
    for row in candidates:
        if not _holds_valid_bytea(
            row, space_id=space_id, model_lbl=model_lbl, dim=dim
        ):
            needs_embed.append(row)
            continue
        if row.embedding is None or row.embedding_checksum is None:
            needs_embed.append(row)
            continue
        decoded = vectors.decode(row.embedding)
        if len(decoded) != dim:
            needs_embed.append(row)
            continue
        migrated.append(
            _PreparedMemoryVector(
                row_id=row.id,
                prior_embedding=row.embedding,
                prior_checksum=row.embedding_checksum,
                scope=row.scope,
                owner_id=row.owner_id,
                space_id=space_id,
                model_lbl=model_lbl,
                dimensions=dim,
                checksum=row.embedding_checksum,
                created_at_us=datetime_to_us(row.created_at),
                vector=decoded,
            )
        )
    return migrated, needs_embed


@dataclass(frozen=True)
class MilvusLongTermStore:
    """以关系表为正文真源、以 Milvus 为向量索引的助手长期记忆仓储实现。"""

    sessions: SessionFactory
    client: AsyncMilvusClient
    embedder: EmbeddingAdapter | None = None

    @property
    def can_rank(self) -> bool:
        """判断当前是否具备向量排序检索能力。"""
        return (
            isinstance(self.embedder, SnapshotEmbeddingAdapter)
            and self.embedder.is_ready
        )

    async def remember(self, item: Knowledge) -> Remembered:
        """保存一条长期记忆，在嵌入或 Milvus 异常时 fail-open 保留正文。

        Args: item。
        """
        batch = await self._embed_many([f"{item.title}\n{item.body}"])
        chunk_id = uuid7()
        created_at_us = datetime_to_us(utcnow())
        is_indexed = False
        space_id: str | None = None
        model_lbl: str | None = None
        dimensions: int | None = None
        checksum: str | None = None
        if batch is not None:
            vector = [float(component) for component in batch.vectors[0]]
            encoded = vectors.encode(vector)
            candidate_dim = len(vector)
            candidate_checksum = hashlib.sha256(encoded).hexdigest()
            candidate_model = _model_label(batch.model)
            prepared = _PreparedMemoryVector(
                row_id=chunk_id,
                prior_embedding=None,
                prior_checksum=None,
                scope=item.scope,
                owner_id=item.owner_id,
                space_id=batch.identity,
                model_lbl=candidate_model,
                dimensions=candidate_dim,
                checksum=candidate_checksum,
                created_at_us=created_at_us,
                vector=vector,
            )
            try:
                await self._upsert_vectors(candidate_dim, (prepared,))
            except Exception as error:
                _logger.warning(
                    "memory_milvus_write_failed",
                    "长期记忆写入 Milvus 失败，降级仅保存关系正文",
                    reason=type(error).__name__,
                )
            else:
                is_indexed = True
                space_id = batch.identity
                model_lbl = candidate_model
                dimensions = candidate_dim
                checksum = candidate_checksum
        async with self.sessions() as session:
            session.add(
                KnowledgeChunk(
                    id=chunk_id,
                    scope=item.scope,
                    owner_id=item.owner_id,
                    title=item.title,
                    body=item.body,
                    embedding=None,
                    embedding_space_id=space_id,
                    embedding_model=model_lbl,
                    dimensions=dimensions,
                    embedding_checksum=checksum,
                )
            )
            await session.flush()
        return Remembered(
            id=str(chunk_id),
            is_searchable=(
                is_indexed and batch is not None and self._is_current(batch)
            ),
        )

    async def search(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> list[Hit]:
        """按相似度在指定归属范围内检索长期记忆。

        Args: query, scope, owner_id, limit。
        """
        return (await self.search_report(query, scope, owner_id, limit)).hits

    async def search_report(
        self, query: str, scope: Scope, owner_id: str, limit: int
    ) -> SearchReport:
        """执行惰性补算、隔离近邻召回、关系水合核验并报告完整性。

        Args: query, scope, owner_id, limit。
        """
        started_s = time.monotonic()
        batch = await self._embed_many([query])
        if batch is None:
            return SearchReport([], False, "嵌入不可用，本次记忆检索未完成。")
        dim = len(batch.vectors[0])
        try:
            _validate_dimensions(dim)
        except ValueError:
            return SearchReport(
                [], False, "嵌入向量维度超出向量库限制，本次记忆检索未完成。"
            )
        model_lbl = _model_label(batch.model)
        has_backfilled = await self._backfill_pending(
            scope, owner_id, batch, model_lbl=model_lbl, dim=dim
        )
        if not self._is_current(batch):
            return SearchReport(
                [], False, "本次检索期间向量空间已切换，请重新查询。"
            )
        raw_hits, is_search_ok = await self._search_milvus(
            scope=scope,
            owner_id=owner_id,
            batch=batch,
            dim=dim,
            limit=limit,
            has_backfilled=has_backfilled,
        )
        if not is_search_ok:
            return SearchReport(
                [], False, "向量库暂不可用，本次记忆检索未完成。"
            )
        hits, remaining = await self._hydrate_and_count(
            raw_hits=raw_hits,
            scope=scope,
            owner_id=owner_id,
            space_id=batch.identity,
            model_lbl=model_lbl,
            dim=dim,
            limit=limit,
        )
        is_complete = remaining == 0
        _logger.info(
            "memory_search",
            "一次长期记忆检索",
            scope=scope,
            hits=len(hits),
            elapsed_ms=round((time.monotonic() - started_s) * 1000),
        )
        return SearchReport(
            hits,
            is_complete,
            "" if is_complete else "记忆扫描或补算未完成，仅返回已核验的匹配。",
        )

    async def _upsert_vectors(
        self, dim: int, items: Sequence[_PreparedMemoryVector]
    ) -> None:
        """确保目标维度集合就绪并批量写入长期记忆向量。

        Args: dim, items。
        """
        if not items:
            return
        spec = assistant_memory_collection_spec(dim)
        await self.client.ensure_collection(spec)
        await self.client.upsert(
            spec.name, [item.to_milvus_row() for item in items]
        )

    async def _backfill_pending(
        self,
        scope: Scope,
        owner_id: str,
        space: EmbeddingBatch,
        *,
        model_lbl: str,
        dim: int,
    ) -> bool:
        """对未对齐记录执行零模型开销历史字节迁移与增量重算补齐。

        Args: scope, owner_id, space, model_lbl, dim。
        """
        candidates = await self._load_unaligned_candidates(
            scope, owner_id, space.identity, model_lbl, dim
        )
        if not candidates:
            return False
        migrated, needs_embed = _split_migration_candidates(
            candidates, space_id=space.identity, model_lbl=model_lbl, dim=dim
        )
        reembedded = await self._prepare_reembedded(
            needs_embed, space=space, dim=dim
        )
        prepared = [*migrated, *reembedded]
        if not prepared:
            return False
        try:
            await self._upsert_vectors(dim, prepared)
        except Exception as error:
            _logger.warning(
                "memory_milvus_backfill_failed",
                "长期记忆惰性补算写入 Milvus 失败，等待下次重试",
                reason=type(error).__name__,
                count=len(prepared),
            )
            return False
        await self._commit_backfill_metadata(prepared)
        return True

    async def _load_unaligned_candidates(
        self,
        scope: Scope,
        owner_id: str,
        space_id: str,
        model_lbl: str,
        dim: int,
    ) -> list[KnowledgeChunk]:
        """按创建时间倒序读取至多 MAX_BACKFILL 条待补齐记忆记录。

        Args: scope, owner_id, space_id, model_lbl, dim。
        """
        predicate = _unaligned_predicate(space_id, model_lbl, dim)
        async with self.sessions() as session:
            found = await session.scalars(
                select(KnowledgeChunk)
                .where(
                    KnowledgeChunk.scope == scope,
                    KnowledgeChunk.owner_id == owner_id,
                    predicate,
                )
                .order_by(
                    KnowledgeChunk.created_at.desc(), KnowledgeChunk.id.desc()
                )
                .limit(MAX_BACKFILL)
            )
            return list(found.all())

    async def _prepare_reembedded(
        self,
        rows: Sequence[KnowledgeChunk],
        *,
        space: EmbeddingBatch,
        dim: int,
    ) -> list[_PreparedMemoryVector]:
        """对缺少或失效向量的候选记录批量重新嵌入并组装写入载荷。

        Args: rows, space, dim。
        """
        if not rows:
            return []
        reembedded = await self._embed_many(
            [f"{row.title}\n{row.body}" for row in rows]
        )
        if (
            reembedded is None
            or reembedded.identity != space.identity
            or len(reembedded.vectors) != len(rows)
        ):
            return []
        reembed_model = _model_label(reembedded.model)
        prepared: list[_PreparedMemoryVector] = []
        for row, raw_vector in zip(rows, reembedded.vectors, strict=True):
            vector = [float(component) for component in raw_vector]
            if len(vector) != dim:
                continue
            encoded = vectors.encode(vector)
            prepared.append(
                _PreparedMemoryVector(
                    row_id=row.id,
                    prior_embedding=row.embedding,
                    prior_checksum=row.embedding_checksum,
                    scope=row.scope,
                    owner_id=row.owner_id,
                    space_id=reembedded.identity,
                    model_lbl=reembed_model,
                    dimensions=dim,
                    checksum=hashlib.sha256(encoded).hexdigest(),
                    created_at_us=datetime_to_us(row.created_at),
                    vector=vector,
                )
            )
        return prepared

    async def _commit_backfill_metadata(
        self, prepared: Sequence[_PreparedMemoryVector]
    ) -> None:
        """在行锁 CAS 守卫下更新已补算记忆的关系元数据并清空字节向量列。

        Args: prepared。
        """
        async with self.sessions() as session:
            for item in prepared:
                stored = await session.get(
                    KnowledgeChunk, item.row_id, with_for_update=True
                )
                if stored is None:
                    continue
                if (
                    stored.embedding_checksum != item.prior_checksum
                    or stored.embedding != item.prior_embedding
                ):
                    continue
                stored.embedding = None
                stored.embedding_space_id = item.space_id
                stored.embedding_model = item.model_lbl
                stored.dimensions = item.dimensions
                stored.embedding_checksum = item.checksum

    async def _search_milvus(
        self,
        *,
        scope: Scope,
        owner_id: str,
        batch: EmbeddingBatch,
        dim: int,
        limit: int,
        has_backfilled: bool,
    ) -> tuple[list[MilvusSearchHit], bool]:
        """按归属与空间三元过滤在 Milvus 执行余弦近邻召回。

        Args: scope, owner_id, batch, dim, limit, has_backfilled。
        """
        if limit <= 0:
            return [], True
        filter_expr = (
            f'{milvus_eq_filter("scope", scope)} and '
            f'{milvus_eq_filter("owner_id", owner_id)} and '
            f'{milvus_eq_filter("embedding_space_id", batch.identity)}'
        )
        search_limit = min(
            max(limit * _SEARCH_FACTOR, _SEARCH_FLOOR),
            _SEARCH_CAP,
        )
        options = MilvusSearchOptions(
            filter_expr=filter_expr,
            output_fields=("chunk_id", "embedding_model", "embedding_checksum"),
            metric_type="COSINE",
            search_params={"ef": max(_EF_MIN, search_limit * _EF_FACTOR)},
            consistency_level="Strong" if has_backfilled else None,
        )
        try:
            hits = await self.client.search(
                assistant_memory_collection(dim),
                vector=batch.vectors[0],
                anns_field="embedding",
                limit=search_limit,
                options=options,
            )
        except MilvusError as error:
            if error.is_collection_not_found:
                return [], True
            _logger.warning(
                "memory_milvus_search_failed",
                "长期记忆 Milvus 检索失败",
                kind=error.kind.value,
            )
            return [], False
        except Exception as error:
            _logger.warning(
                "memory_milvus_search_failed",
                "长期记忆 Milvus 检索异常",
                reason=type(error).__name__,
            )
            return [], False
        return hits, True

    async def _hydrate_and_count(
        self,
        *,
        raw_hits: Sequence[MilvusSearchHit],
        scope: Scope,
        owner_id: str,
        space_id: str,
        model_lbl: str,
        dim: int,
        limit: int,
    ) -> tuple[list[Hit], int]:
        """从关系库水合并逐条核验命中记录，同时统计剩余未补齐条数。

        Args: raw_hits, scope, owner_id, space_id, model_lbl, dim, limit。
        """
        parsed_hits: list[tuple[uuid.UUID, MilvusSearchHit]] = []
        hit_ids: list[uuid.UUID] = []
        seen_ids: set[uuid.UUID] = set()
        for hit in raw_hits:
            chunk_id = _parse_chunk_uuid(hit.fields.get("chunk_id") or hit.id)
            if chunk_id is None or chunk_id in seen_ids:
                continue
            seen_ids.add(chunk_id)
            hit_ids.append(chunk_id)
            parsed_hits.append((chunk_id, hit))
        predicate = _unaligned_predicate(space_id, model_lbl, dim)
        async with self.sessions() as session:
            rows_by_id: dict[uuid.UUID, KnowledgeChunk] = {}
            if hit_ids:
                loaded = await session.scalars(
                    select(KnowledgeChunk).where(KnowledgeChunk.id.in_(hit_ids))
                )
                rows_by_id = {row.id: row for row in loaded.all()}
            remaining_count = await session.scalar(
                select(func.count())
                .select_from(KnowledgeChunk)
                .where(
                    KnowledgeChunk.scope == scope,
                    KnowledgeChunk.owner_id == owner_id,
                    predicate,
                )
            )
        verified: list[tuple[float, KnowledgeChunk]] = []
        for chunk_id, hit in parsed_hits:
            if hit.score <= 0:
                continue
            row = rows_by_id.get(chunk_id)
            if row is None:
                continue
            hit_model = str(hit.fields.get("embedding_model", ""))
            hit_checksum = str(hit.fields.get("embedding_checksum", ""))
            if (
                row.scope != scope
                or row.owner_id != owner_id
                or row.embedding is not None
                or row.embedding_space_id != space_id
                or row.embedding_model != model_lbl
                or row.dimensions != dim
                or row.embedding_checksum is None
                or row.embedding_checksum != hit_checksum
                or hit_model != model_lbl
            ):
                continue
            verified.append((float(hit.score), row))
        verified.sort(key=lambda pair: pair[0], reverse=True)
        hits = [
            Hit(
                id=str(row.id),
                title=row.title,
                body=row.body,
                score=score,
                has_vector=True,
            )
            for score, row in verified[: max(0, limit)]
        ]
        return hits, int(remaining_count or 0)

    def _is_current(self, batch: EmbeddingBatch) -> bool:
        """判断给定嵌入批次是否仍属于当前活动向量空间。Args: batch。"""
        return (
            isinstance(self.embedder, SnapshotEmbeddingAdapter)
            and self.embedder.identity == batch.identity
        )

    async def _embed_many(self, texts: Sequence[str]) -> EmbeddingBatch | None:
        """批量计算文本嵌入向量，失败时记录告警并返回空值。Args: texts。"""
        if not isinstance(self.embedder, SnapshotEmbeddingAdapter):
            return None
        try:
            return await self.embedder.embed_batch(texts)
        except Exception as error:
            _logger.warning(
                "memory_embed_failed",
                "本批嵌入未完成",
                reason=type(error).__name__,
                count=len(texts),
            )
            return None

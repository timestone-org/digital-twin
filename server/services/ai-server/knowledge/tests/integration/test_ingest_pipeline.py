"""验证文档摄取管线在数据库侧的状态流转、分块与向量索引契约。"""

import uuid
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace

import pytest
from integration.embedding_support import CertifiedTestEmbedder
from sqlalchemy import func, select, update

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.models import (
    KnowledgeChunk,
    KnowledgeDocument,
)
from knowledge_server.apps.knowledge.services.embedding.space import tag
from knowledge_server.apps.knowledge.services.indexing import (
    IndexPair,
    PgVectorIndex,
    VectorQuery,
    build_indexes,
)
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
    IngestFailed,
    Sessions,
    ingest,
    mark_failed,
)
from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.sources import UPLOAD_KIND

pytestmark = pytest.mark.requires_postgres

BODY = (  # 可切分为多块的测试文档正文
    "# 冷却水\n"
    "出口温度不得高于 65 ℃。运行中每班巡检一次进出口压差，"
    "压差超过 0.15 MPa 时先清洗板式换热器再复查。补水电导率长期"
    "高于 300 μS/cm 的，按季度做一次全系统排污，排污后补水至视镜"
    "中位线，并记录本次补水量与电导率读数备查。\n\n"
    "# 润滑\n"
    "每 500 小时换一次油。换油前先取样送检，含水量超过 0.1% 或"
    "黏度偏离牌号 ±10% 的按提前换油处理。加注量以视镜中位线为准，"
    "过量会让轴承温升偏高而不报警，因此加注后要复测一次温升并留档。\n"
)


@dataclass(frozen=True)
class _Source:
    """把固定的一份原件交回去的假来源。"""

    content: bytes
    kind: str = UPLOAD_KIND

    async def discover(
        self, config: dict[str, object], cursor: str | None
    ) -> object:
        """发现待摄取条目（测试桩未实现）。Args: config, cursor。"""
        del config, cursor
        raise NotImplementedError

    async def fetch(self, config: dict[str, object], ref: str) -> RawItem:
        """返回固定的文档原件。Args: config, ref。"""
        del config
        return RawItem(
            filename=ref, media_type="text/markdown", content=self.content
        )


@dataclass(frozen=True)
class _Missing:
    """原件已经不在了的假来源。"""

    kind: str = UPLOAD_KIND

    async def discover(
        self, config: dict[str, object], cursor: str | None
    ) -> object:
        """发现待摄取条目（测试桩未实现）。Args: config, cursor。"""
        del config, cursor
        raise NotImplementedError

    async def fetch(self, config: dict[str, object], ref: str) -> RawItem:
        """模拟原件缺失并抛出未找到错误。Args: config, ref。"""
        del config
        raise FileNotFoundError(ref)


@dataclass(frozen=True)
class _Embedder(CertifiedTestEmbedder):
    """生成与目标维度一致的稳定测试向量。"""

    dimensions: int
    id: str = "fake"
    model: str | None = "fake-model"
    max_input_tokens: int = 512
    can_embed: bool = True

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """为给定文本列表生成测试向量。Args: texts。"""
        made: list[list[float]] = []
        for one in texts:
            head = [float(len(one) % 7), 1.0, 0.5, float(len(one) % 3)]
            made.append((head + [0.0] * self.dimensions)[: self.dimensions])
        return made


@dataclass(frozen=True)
class _NoEmbedder:
    """表示未配置嵌入能力的测试嵌入器。"""

    dimensions: int = 0
    id: str = "none"
    model: str | None = None
    max_input_tokens: int = 0
    can_embed: bool = False

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """断言未被调用。Args: texts。"""
        del texts
        raise AssertionError("不该被调到")


class _LateEmbedder(CertifiedTestEmbedder):
    """刷过目录之后才算得出向量的那一路，与生产的动态嵌入档同形。"""

    id = "late"
    model = "late-model"

    def __init__(self, dimensions: int) -> None:
        """初始化延迟就绪的测试嵌入器。Args: dimensions。"""
        self.dimensions = dimensions
        self.max_input_tokens = 512
        self.refreshes = 0
        self._is_ready = False

    @property
    def can_embed(self) -> bool:
        """刷过一次目录才算接上。"""
        return self._is_ready

    async def arrive(self) -> None:
        """一次目录刷新：拉完之后这一路就解得出端点了。"""
        self.refreshes += 1
        self._is_ready = True

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """与 `_Embedder` 同一套假向量。

        Args: texts。
        """
        return await _Embedder(dimensions=self.dimensions).embed(texts)


def _deps(
    source: object, embedder: object, _pair: IndexPair | None = None
) -> IngestDeps:
    """构造测试用摄取管线依赖集合。Args: source, embedder, _pair。"""
    del _pair
    return IngestDeps(
        sources=(source,),  # pyright: ignore[reportArgumentType]
        embedder=embedder,  # pyright: ignore[reportArgumentType]
        pool=ThreadPoolExecutor(max_workers=1),
        store=None,
        parse_timeout_s=30.0,
        batch_size=2,
    )


async def _seeded(sessions: object) -> tuple[uuid.UUID, uuid.UUID]:
    """创建测试知识库、来源与待摄取文档。Args: sessions。"""
    document_id = uuid.uuid4()
    async with sessions() as session:  # pyright: ignore[reportCallIssue]
        base = await crud.knowledge_base.insert_base(
            session,
            crud.knowledge_base.BaseWrite(
                name="手册库",
                description="",
                owner_id="tester",
                embedding_model=None,
                dimensions=None,
                retrieval_strategy="hybrid",
            ),
        )
        source = await crud.source.insert_source(
            session, base.id, UPLOAD_KIND, "上传", {}
        )
        base_id = base.id
        await crud.document.insert_document(
            session,
            crud.document.DocumentWrite(
                document_id=document_id,
                base_id=base_id,
                source_id=source.id,
                external_ref="手册.md",
                title="手册.md",
                media_type="text/markdown",
                object_key="k",
                byte_size=len(BODY),
                content_hash="a" * 64,
            ),
        )
    return (base_id, document_id)


def _pair(dimensions: int) -> IndexPair:
    """按目标维数构造索引对。Args: dimensions。"""
    return build_indexes(dimensions)


async def _status(sessions: object, document_id: uuid.UUID) -> str:
    """读取文档当前摄取状态。Args: sessions, document_id。"""
    async with sessions() as session:  # pyright: ignore[reportCallIssue]
        row = await crud.document.get_document(session, document_id)
        return "" if row is None else row.status


async def _chunks(sessions: object, base_id: uuid.UUID) -> int:
    """统计知识库当前文档块数量。Args: sessions, base_id。"""
    async with sessions() as session:  # pyright: ignore[reportCallIssue]
        found = await session.execute(
            select(func.count())
            .select_from(KnowledgeChunk)
            .where(KnowledgeChunk.base_id == base_id)
        )
        return int(found.scalar_one())


async def test_a_document_walks_all_the_way_to_ready(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证文档摄取全流程完成并进入就绪状态。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await _seeded(db_sessions)
    made = await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        _deps(
            _Source(BODY.encode("utf-8")),
            _Embedder(db_dimensions),
            _pair(db_dimensions),
        ),
        document_id,
    )
    assert made == "ready"
    assert await _status(db_sessions, document_id) == "ready"
    assert await _chunks(db_sessions, base_id) == 2


async def test_running_twice_changes_nothing(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证重复摄取已就绪文档时会跳过且不改变结果。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await _seeded(db_sessions)
    deps = _deps(
        _Source(BODY.encode("utf-8")),
        _Embedder(db_dimensions),
        _pair(db_dimensions),
    )
    await ingest(
        db_sessions, deps, document_id
    )  # pyright: ignore[reportArgumentType]
    second = await ingest(
        db_sessions, deps, document_id
    )  # pyright: ignore[reportArgumentType]
    assert second == "skipped"
    assert await _chunks(db_sessions, base_id) == 2


async def test_no_embedder_fails_the_document_and_says_what_is_missing(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证缺少嵌入器时文档摄取失败并指明缺失配置。

    Args: db_sessions, db_dimensions。
    """
    _base_id, document_id = await _seeded(db_sessions)
    with pytest.raises(IngestFailed, match="知识库嵌入"):
        await ingest(
            db_sessions,  # pyright: ignore[reportArgumentType]
            _deps(
                _Source(BODY.encode("utf-8")),
                _NoEmbedder(),
                _pair(db_dimensions),
            ),
            document_id,
        )


async def test_the_catalog_is_refreshed_before_asking_if_it_can_embed(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证检查嵌入能力前会先刷新模型目录。

    Args: db_sessions, db_dimensions。
    """
    _base_id, document_id = await _seeded(db_sessions)
    late = _LateEmbedder(db_dimensions)
    deps = replace(
        _deps(_Source(BODY.encode("utf-8")), late, _pair(db_dimensions)),
        refresh=late.arrive,
    )
    made = await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        deps,
        document_id,
    )
    assert made == "ready"
    assert late.refreshes == 1


async def test_the_status_is_visible_between_stages(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证摄取各阶段之间的中间状态对外可见。

    Args: db_sessions, db_dimensions。
    """
    _base_id, document_id = await _seeded(db_sessions)
    with pytest.raises(IngestFailed):
        await ingest(
            db_sessions,  # pyright: ignore[reportArgumentType]
            _deps(_Missing(), _Embedder(db_dimensions), _pair(db_dimensions)),
            document_id,
        )
    assert await _status(db_sessions, document_id) == "parsing"


async def test_a_missing_original_fails_without_retrying(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证原件缺失时摄取直接失败且不触发重试。

    Args: db_sessions, db_dimensions。
    """
    _base_id, document_id = await _seeded(db_sessions)
    with pytest.raises(IngestFailed, match="不在对象存储里"):
        await ingest(
            db_sessions,  # pyright: ignore[reportArgumentType]
            _deps(_Missing(), _Embedder(db_dimensions), _pair(db_dimensions)),
            document_id,
        )


async def test_a_failure_reason_lands_on_the_row(
    db_sessions: Sessions,
) -> None:
    """验证摄取失败原因会持久化到文档记录中。Args: db_sessions。"""
    _base_id, document_id = await _seeded(db_sessions)
    async with db_sessions() as session:
        assert await crud.document.claim_ingest(session, document_id, None)
    await mark_failed(
        db_sessions,
        document_id,
        "认不出这是什么格式",
    )
    async with db_sessions() as session:
        row = await crud.document.get_document(session, document_id)
    assert row is not None
    assert row.status == "failed"
    assert row.failure_reason == "认不出这是什么格式"


async def test_a_missing_document_is_not_an_error(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证摄取已删除文档时安静跳过且不报错。

    Args: db_sessions, db_dimensions。
    """
    made = await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        _deps(
            _Source(BODY.encode("utf-8")),
            _Embedder(db_dimensions),
            _pair(db_dimensions),
        ),
        uuid.uuid4(),
    )
    assert made == "skipped"


async def test_the_indexed_chunk_comes_back_from_pgvector(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证摄取完成后文档块向量可被检索召回。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await _seeded(db_sessions)
    embedder = _Embedder(db_dimensions)
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        _deps(_Source(BODY.encode("utf-8")), embedder, _pair(db_dimensions)),
        document_id,
    )
    probe = (await embedder.embed(["出口温度不得高于 65 ℃"]))[0]
    assert embedder.space is not None
    model_tag = tag(embedder.space.identity)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        found = await PgVectorIndex(dimensions=db_dimensions).search(
            session,
            VectorQuery(
                model_tag=model_tag, base_id=base_id, vector=probe, limit=5
            ),
        )
    assert found
    assert all(one.score > 0 for one in found)
    assert all("向量近邻" in one.why for one in found)


async def test_a_reingest_replaces_the_old_vectors(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证重新摄取会替换旧向量并保持数量一致。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await _seeded(db_sessions)
    embedder = _Embedder(db_dimensions)
    deps = _deps(_Source(BODY.encode("utf-8")), embedder, _pair(db_dimensions))
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        deps,
        document_id,
    )
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        await session.execute(
            update(KnowledgeDocument)
            .where(KnowledgeDocument.id == document_id)
            .values(status="pending", failure_reason="")
        )
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        deps,
        document_id,
    )
    probe = (await embedder.embed(["出口温度不得高于 65 ℃"]))[0]
    assert embedder.space is not None
    model_tag = tag(embedder.space.identity)
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        found = await PgVectorIndex(dimensions=db_dimensions).search(
            session,
            VectorQuery(
                model_tag=model_tag, base_id=base_id, vector=probe, limit=10
            ),
        )
    assert len(found) == await _chunks(db_sessions, base_id)


async def test_a_document_with_no_text_fails_instead_of_going_ready(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证无法提取文字的文档摄取失败而非进入就绪态。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await _seeded(db_sessions)
    with pytest.raises(IngestFailed, match="没有从这份原件里解出任何文字"):
        await ingest(
            db_sessions,  # pyright: ignore[reportArgumentType]
            _deps(
                _Source(b"   \n\n  \n"),
                _Embedder(db_dimensions),
                _pair(db_dimensions),
            ),
            document_id,
        )
    assert await _chunks(db_sessions, base_id) == 0


async def test_a_base_made_before_the_embedder_is_pinned_once_indexed(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证早先未绑定嵌入档的知识库在首次摄取后补齐绑定信息。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await _seeded(db_sessions)
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        _deps(
            _Source(BODY.encode("utf-8")),
            _Embedder(db_dimensions),
            _pair(db_dimensions),
        ),
        document_id,
    )
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        base = await crud.knowledge_base.get_base(session, base_id)
    assert base is not None
    assert base.embedding_model == "fake-model"
    assert base.dimensions == db_dimensions

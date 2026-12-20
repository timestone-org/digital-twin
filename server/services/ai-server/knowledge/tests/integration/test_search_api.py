"""检索面，打真库。整条链走通：传文档 → 摄取 → 检索 → 带出处的召回。"""

import uuid
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import httpx
import pytest
from integration.embedding_support import CertifiedTestEmbedder

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.schemas import SearchIn, SearchOut
from knowledge_server.apps.knowledge.services import search_service
from knowledge_server.apps.knowledge.services.indexing import build_indexes
from knowledge_server.apps.knowledge.services.ingest_pipeline import (
    IngestDeps,
    ingest,
)
from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.reranking import NullReranker
from knowledge_server.apps.knowledge.services.retrieval import (
    RetrievalDeps,
    build_strategies,
)
from knowledge_server.apps.knowledge.services.retrieval.hybrid import (
    EMBEDDING_FAILED_NOTE,
)
from knowledge_server.apps.knowledge.services.sources import UPLOAD_KIND
from knowledge_server.settings import API_PREFIX
from llmcore.errors import ModelUnavailable
from llmcore.rerank import RerankScore

pytestmark = pytest.mark.requires_postgres

BASES = f"{API_PREFIX}/knowledge-bases"  # 知识库接口前缀
DOCS = f"{API_PREFIX}/documents"  # 文档接口前缀

# 用于多块切分测试的示例手册正文
BODY = (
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
class FakeEmbedder(CertifiedTestEmbedder):
    """按输入文本长度生成确定性假向量的嵌入桩。"""

    dimensions: int
    id: str = "fake"
    model: str | None = "fake-model"
    max_input_tokens: int = 512
    can_embed: bool = True

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """为输入文本生成指定维数的确定性向量。Args: texts。"""
        made: list[list[float]] = []
        for one in texts:
            head = [float(len(one) % 7), 1.0, 0.5, float(len(one) % 3)]
            made.append((head + [0.0] * self.dimensions)[: self.dimensions])
        return made


@dataclass(frozen=True)
class FakeSource:
    """把固定的一份原件交回去的假来源。"""

    kind: str = UPLOAD_KIND

    def config_schema(self) -> dict[str, object]:
        """返回空的来源配置 schema。"""
        return {}

    async def discover(
        self, config: dict[str, object], cursor: str | None
    ) -> object:
        """占位发现接口，测试中不支持调用。Args: config, cursor。"""
        del config, cursor
        raise NotImplementedError

    async def fetch(self, config: dict[str, object], ref: str) -> RawItem:
        """返回固定的示例手册原始内容。Args: config, ref。"""
        del config, ref
        return RawItem(
            filename="手册.md",
            media_type="text/markdown",
            content=BODY.encode("utf-8"),
        )


def ingest_deps(embedder: FakeEmbedder) -> IngestDeps:
    """构造测试用文档摄取依赖集合。Args: embedder。"""
    return IngestDeps(
        sources=(FakeSource(),),  # pyright: ignore[reportArgumentType]
        embedder=embedder,  # pyright: ignore[reportArgumentType]
        indexes=build_indexes(embedder.dimensions),
        pool=ThreadPoolExecutor(max_workers=1),
        store=None,
        parse_timeout_s=30.0,
    )


async def seeded(sessions: object) -> tuple[uuid.UUID, uuid.UUID]:
    """创建知识库、来源并登记待摄取文档。Args: sessions。"""
    document_id = uuid.uuid4()
    async with sessions() as session:  # pyright: ignore[reportCallIssue]
        base = await crud.knowledge_base.insert_base(
            session,
            crud.knowledge_base.BaseWrite(
                name="手册库",
                description="",
                owner_id="t",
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
                content_hash="d" * 64,
            ),
        )
    return (base_id, document_id)


async def _base(client: httpx.AsyncClient, strategy: str = "hybrid") -> str:
    """创建知识库并返回其标识。Args: client, strategy。"""
    response = await client.post(
        BASES, json={"name": "手册库", "retrieval_strategy": strategy}
    )
    return str(response.json()["data"]["id"])


async def _uploaded(client: httpx.AsyncClient, base_id: str) -> str:
    """申请上传凭证并登记示例文档。Args: client, base_id。"""
    ticket = await client.post(
        f"{DOCS}:upload-ticket",
        params={"base_id": base_id},
        json={"filename": "手册.md", "size_bytes": 12},
    )
    made = ticket.json()["data"]
    registered = await client.post(
        DOCS,
        params={"base_id": base_id},
        json={"document_id": made["document_id"], "filename": "手册.md"},
    )
    return str(registered.json()["data"]["id"])


async def test_searching_a_base_with_no_documents_is_empty_not_an_error(
    db_client: httpx.AsyncClient,
) -> None:
    """验证空知识库检索返回空结果列表。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.post(
        f"{BASES}/{base_id}:search", json={"query": "出口温度"}
    )
    assert response.status_code == httpx.codes.OK
    assert response.json()["data"]["hits"] == []


async def test_hybrid_says_it_only_ran_the_keyword_lane(
    db_client: httpx.AsyncClient,
) -> None:
    """验证未配置嵌入时混合检索说明仅执行关键词通道。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.post(
        f"{BASES}/{base_id}:search", json={"query": "出口温度"}
    )
    body = response.json()["data"]
    assert body["strategy"] == "hybrid"
    assert "没接嵌入档" in body["note"]


async def test_naive_refuses_instead_of_returning_nothing(
    db_client: httpx.AsyncClient,
) -> None:
    """验证未配置嵌入时纯向量检索返回冲突错误。Args: db_client。"""
    base_id = await _base(db_client, "naive")
    response = await db_client.post(
        f"{BASES}/{base_id}:search", json={"query": "出口温度"}
    )
    assert response.status_code == httpx.codes.CONFLICT
    assert response.json()["code"] == 42306


async def test_an_unknown_strategy_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证未知检索策略被拒绝。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.post(
        f"{BASES}/{base_id}:search",
        json={"query": "甲", "strategy": "乱写的"},
    )
    assert response.status_code == httpx.codes.BAD_REQUEST
    assert response.json()["code"] == 42305


async def test_searching_a_missing_base_is_404(
    db_client: httpx.AsyncClient,
) -> None:
    """验证检索不存在的知识库返回 404。Args: db_client。"""
    response = await db_client.post(
        f"{BASES}/{uuid.uuid4()}:search", json={"query": "甲"}
    )
    assert response.status_code == httpx.codes.NOT_FOUND


async def test_an_empty_query_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证空检索词被拒绝。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.post(
        f"{BASES}/{base_id}:search", json={"query": ""}
    )
    assert response.status_code == httpx.codes.BAD_REQUEST


async def test_the_limit_has_a_ceiling(db_client: httpx.AsyncClient) -> None:
    """验证检索数量上限校验。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.post(
        f"{BASES}/{base_id}:search",
        json={"query": "甲", "limit": 1_000_000},
    )
    assert response.status_code == httpx.codes.BAD_REQUEST


async def test_a_registered_document_is_not_searchable_until_ingested(
    db_client: httpx.AsyncClient,
) -> None:
    """验证仅登记未摄取的文档不可检索。Args: db_client。"""
    base_id = await _base(db_client)
    await _uploaded(db_client, base_id)
    response = await db_client.post(
        f"{BASES}/{base_id}:search", json={"query": "标题"}
    )
    assert response.json()["data"]["hits"] == []


async def test_an_ingested_document_comes_back_with_its_citation(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证摄取后的文档检索返回分块级出处信息。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await seeded(db_sessions)
    embedder = FakeEmbedder(dimensions=db_dimensions)
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        ingest_deps(embedder),
        document_id,
    )
    lanes = build_strategies(
        RetrievalDeps(
            indexes=build_indexes(embedder.dimensions),
            embedder=embedder,  # pyright: ignore[reportArgumentType]
        )
    )
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        made = await search_service.search(
            session,
            lanes,
            base_id,
            SearchIn(query="出口温度", limit=5),
        )
    assert made.hits
    first = made.hits[0]
    assert first.document_title == "手册.md"
    assert first.chunk_id
    assert first.heading_path
    assert first.why


@dataclass
class FakeReranker:
    """把名次整个倒过来的假重排：真排过与没排过一眼就分得出。"""

    id: str = "fake-rerank"
    model: str | None = "rerank-1"
    can_rerank: bool = True
    batch: int = 0

    async def rerank(
        self, query: str, documents: Sequence[str], *, top_n: int
    ) -> list[RerankScore]:
        """按逆序打分并返回重排结果。Args: query, documents, top_n。"""
        del query, top_n
        self.batch = len(documents)
        return [
            RerankScore(index=index, score=float(index + 1))
            for index in reversed(range(len(documents)))
        ]


async def test_the_rerank_lane_decides_the_final_order(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证启用重排时最终顺序由重排通道决定。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await seeded(db_sessions)
    embedder = FakeEmbedder(dimensions=db_dimensions)
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        ingest_deps(embedder),
        document_id,
    )
    lane = FakeReranker()
    plain = await _searched(db_sessions, base_id, embedder, NullReranker())
    ranked = await _searched(db_sessions, base_id, embedder, lane)
    assert plain.hits
    assert ranked.hits
    assert [one.chunk_id for one in ranked.hits] == [
        one.chunk_id for one in reversed(plain.hits)
    ]
    assert "重排" in ranked.hits[0].why


async def test_the_rerank_lane_gets_a_wider_batch_than_what_is_asked_for(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证重排通道接收的候选数大于请求返回数。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await seeded(db_sessions)
    embedder = FakeEmbedder(dimensions=db_dimensions)
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        ingest_deps(embedder),
        document_id,
    )
    lane = FakeReranker()
    made = await _searched(db_sessions, base_id, embedder, lane, limit=1)
    assert len(made.hits) == 1
    assert lane.batch > 1


async def _searched(
    db_sessions: object,
    base_id: uuid.UUID,
    embedder: FakeEmbedder,
    reranker: object,
    limit: int = 2,
) -> SearchOut:
    """按给定的重排跑一次 hybrid 检索。

    Args: db_sessions, base_id, embedder, reranker, limit。
    """
    deps = RetrievalDeps(
        indexes=build_indexes(embedder.dimensions),
        embedder=embedder,  # pyright: ignore[reportArgumentType]
        reranker=reranker,  # pyright: ignore[reportArgumentType]
    )
    async with db_sessions() as session:  # pyright: ignore[reportCallIssue]
        return await search_service.search(
            session,
            build_strategies(deps),
            base_id,
            SearchIn(query="出口温度", limit=limit),
        )


async def test_ask_refuses_a_strategy_that_only_retrieves(
    db_client: httpx.AsyncClient,
) -> None:
    """验证仅检索策略调用问答接口时返回冲突。Args: db_client。"""
    base_id = await _base(db_client)
    response = await db_client.post(
        f"{BASES}/{base_id}:ask", json={"question": "出口温度多少"}
    )
    assert response.status_code == httpx.codes.CONFLICT
    assert response.json()["code"] == 42309
    assert "agentic" in response.json()["message"]


async def test_ask_with_agentic_reports_the_missing_model(
    db_client: httpx.AsyncClient,
) -> None:
    """验证未配置对话模型时问答策略如实报错。Args: db_client。"""
    base_id = await _base(db_client, "agentic")
    response = await db_client.post(
        f"{BASES}/{base_id}:ask", json={"question": "出口温度多少"}
    )
    assert response.status_code == httpx.codes.CONFLICT
    assert response.json()["code"] == 42306
    assert "对话档" in response.json()["message"]


async def test_capabilities_lists_agentic_as_installed_but_not_ready(
    db_client: httpx.AsyncClient,
) -> None:
    """验证能力接口区分已安装策略与就绪策略。Args: db_client。"""
    response = await db_client.get(f"{API_PREFIX}/capabilities")
    body = response.json()["data"]
    assert "agentic" in body["strategies"]
    assert "agentic" not in body["ready_strategies"]
    assert "hybrid" in body["ready_strategies"]


@dataclass(frozen=True)
class DownEmbedder(CertifiedTestEmbedder):
    """入库时好好的、检索时端点连不上的那一路。"""

    dimensions: int
    id: str = "fake"
    model: str | None = "fake-model"
    max_input_tokens: int = 512
    can_embed: bool = True

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """模拟嵌入端点不可用异常。Args: texts。"""
        del texts
        raise ModelUnavailable("连不上嵌入端点")


async def test_hybrid_falls_back_to_keywords_when_the_embedder_is_down(
    db_sessions: object, db_dimensions: int
) -> None:
    """验证嵌入端点不可用时混合检索回退关键词并标注说明。

    Args: db_sessions, db_dimensions。
    """
    base_id, document_id = await seeded(db_sessions)
    await ingest(
        db_sessions,  # pyright: ignore[reportArgumentType]
        ingest_deps(FakeEmbedder(dimensions=db_dimensions)),
        document_id,
    )
    made = await _searched(
        db_sessions,
        base_id,
        DownEmbedder(
            dimensions=db_dimensions
        ),  # pyright: ignore[reportArgumentType]
        NullReranker(),
    )
    assert made.strategy == "hybrid"
    assert made.note == EMBEDDING_FAILED_NOTE

"""按配置装配索引、外部解析后端与检索策略依赖。"""

from dataclasses import dataclass, field
from typing import Protocol, runtime_checkable

from knowledge_server.apps.knowledge.crud.session_route import (
    SessionFactory,
    paired_session_factory,
)
from knowledge_server.apps.knowledge.services.embedding import Embedder
from knowledge_server.apps.knowledge.services.indexing import (
    PGVECTOR,
    IndexPair,
    build_indexes,
)
from knowledge_server.apps.knowledge.services.llm import Answerer
from knowledge_server.apps.knowledge.services.parsing import (
    ExternalParserBackend,
    MineruBackend,
)
from knowledge_server.apps.knowledge.services.reranking import (
    NullReranker,
    Reranker,
)
from knowledge_server.apps.knowledge.services.retrieval import (
    RetrievalDeps,
    RetrievalStrategy,
    build_strategies,
)
from knowledge_server.llm_purposes import PURPOSE_PARSE
from knowledge_server.schema import SchemaFacts
from knowledge_server.settings import Settings
from lib.db import AsyncMilvusClient, Database
from llmcore import ModelCatalog
from llmcore.catalog import MODEL_KIND_PARSER, PROVIDER_KIND_MINERU


def paired_sessions(
    relational: Database,
    vector: Database | None,
    *,
    milvus_client: AsyncMilvusClient | None = None,
) -> SessionFactory:
    """按向量存储配置返回绑定关系库与向量客户端或会话的工厂。

    Args: relational, vector, milvus_client。
    """
    return paired_session_factory(
        relational, vector, milvus_client=milvus_client
    )


def index_pair(settings: Settings, facts: SchemaFacts) -> IndexPair:
    """装配当前使用的向量与关键词索引组合。

    Args: settings, facts。
    """
    return build_indexes(
        facts.dimensions_or(settings.embedding_dimensions),
        supported_dimensions=facts.supported_or(settings.embedding_dimensions),
        vector_engine=getattr(settings, "vector_engine", PGVECTOR),
    )


def external_parsers(
    settings: Settings,
    catalog: ModelCatalog | None = None,
) -> tuple[ExternalParserBackend, ...]:
    """装配当前部署启用的外部解析后端列表（ADR-0043）。

    Args: settings, catalog。
    """
    if catalog is not None and catalog.assigned(PURPOSE_PARSE) is not None:
        resolved = catalog.resolve(PURPOSE_PARSE)
        if (
            resolved is None
            or resolved.provider.kind != PROVIDER_KIND_MINERU
            or resolved.model.kind != MODEL_KIND_PARSER
        ):
            return ()
        provider = resolved.provider
        options = provider.options or {}
        return (
            MineruBackend(
                base_url=provider.base_url,
                api_key=provider.api_key,
                lang=options.get("lang", settings.mineru_lang),
                formula_enabled=options.get(
                    "formula_enabled", settings.mineru_formula_enabled
                ),
                table_enabled=options.get(
                    "table_enabled", settings.mineru_table_enabled
                ),
            ),
        )
    if not settings.mineru_enabled:
        return ()
    return (
        MineruBackend(
            base_url=settings.mineru_base_url,
            lang=settings.mineru_lang,
            formula_enabled=settings.mineru_formula_enabled,
            table_enabled=settings.mineru_table_enabled,
            api_key=settings.mineru_api_key,
        ),
    )


@dataclass(frozen=True)
class Lanes:
    """检索策略装配所需的运行依赖集合。"""

    settings: Settings
    facts: SchemaFacts
    embedder: Embedder
    answerer: Answerer
    reranker: Reranker = field(default_factory=NullReranker)


@runtime_checkable
class LanesSource(Protocol):
    """提供检索策略装配依赖的协议接口。"""

    @property
    def settings(self) -> Settings:
        """返回服务运行配置。"""
        ...

    @property
    def schema(self) -> SchemaFacts:
        """返回当前数据库结构信息。"""
        ...

    @property
    def embedder(self) -> Embedder:
        """返回嵌入模型客户端。"""
        ...

    @property
    def answerer(self) -> Answerer:
        """返回问答生成模型客户端。"""
        ...

    @property
    def reranker(self) -> Reranker:
        """返回重排模型客户端。"""
        ...


def lanes_of(source: LanesSource) -> Lanes:
    """从依赖来源提取检索策略装配依赖集合。

    Args: source。
    """
    return Lanes(
        settings=source.settings,
        facts=source.schema,
        embedder=source.embedder,
        answerer=source.answerer,
        reranker=source.reranker,
    )


def strategies(lanes: Lanes) -> tuple[RetrievalStrategy, ...]:
    """装配当前可用的检索策略列表。

    Args: lanes。
    """
    return build_strategies(
        RetrievalDeps(
            indexes=index_pair(lanes.settings, lanes.facts),
            embedder=lanes.embedder,
            answerer=lanes.answerer,
            reranker=lanes.reranker,
        )
    )

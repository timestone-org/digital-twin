"""装配知识库服务进程内的全部长生命周期协作对象。"""

import uuid
from dataclasses import dataclass, field

import httpx
from langchain_core.language_models import BaseChatModel

from ai_server.model_runtime import ModelClients, ModelClientsFactory
from knowledge_server.apps.chat.skills import default_catalog, load_catalog
from knowledge_server.apps.knowledge.services.assembly import (
    external_parsers,
)
from knowledge_server.apps.knowledge.services.docx_preview import (
    DocumentPreviewer,
    build_previewer,
)
from knowledge_server.apps.knowledge.services.embedding import (
    Embedder,
)
from knowledge_server.apps.knowledge.services.embedding.catalog import (
    CatalogEmbedder,
    CatalogTransport,
)
from knowledge_server.apps.knowledge.services.llm import (
    Answerer,
    ResponderAnswerer,
)
from knowledge_server.apps.knowledge.services.parsing import (
    ExternalParserBackend,
)
from knowledge_server.apps.knowledge.services.reranking import (
    Reranker,
    build_reranker,
)
from knowledge_server.apps.knowledge.services.sources import (
    IdentityRefresher,
    KnowledgeSource,
    SourceDeps,
    build_sources,
)
from knowledge_server.apps.speech.services.config import resolve_asr
from knowledge_server.apps.speech.services.funasr import FunAsrConfig
from knowledge_server.llm_adapters import AdapterDeps, CatalogChatAdapter
from knowledge_server.llm_purposes import PURPOSE_RERANK
from knowledge_server.schema import SchemaFacts
from knowledge_server.settings import DB_SCHEMA, ROLE_WORKER, Settings
from lib.cache import Cache
from lib.db import AsyncMilvusClient, Database
from lib.idempotency import IdempotencyStore
from lib.objectstore import ObjectStore, create_object_store
from lib.resilience import CircuitBreaker
from lib.stream import RedisStream, StreamGroup, StreamLike
from llmcore import (
    CatalogCache,
    CodexTokenClient,
    DynamicRerankAdapter,
    ModelChoice,
    ModelDisabled,
    RerankEndpoint,
)
from llmcore.codex import CodexRewire
from llmcore.guard import GuardedModel
from llmcore.skills import SkillCatalog

IDEMPOTENCY_NAMESPACE = "knowledge-server"  # 幂等记录命名空间
STREAM_READ_MARGIN_S = 2.0  # 消费阻塞读取超时余量（秒）


@dataclass(frozen=True)
class WorkerContainer:
    """提供知识库后台摄取 worker 所需的最小长生命周期对象容器。"""

    settings: Settings
    database: Database
    cache: Cache
    objectstore: ObjectStore  # 原件对象存储客户端
    stream: StreamLike  # 摄取任务消息流客户端
    sources: tuple[KnowledgeSource, ...]  # worker 可访问的知识来源列表
    embedder: Embedder  # 向量嵌入服务入口
    catalog: CatalogCache  # 模型目录缓存
    # 启动后读取的库表结构信息
    schema: SchemaFacts = field(default_factory=SchemaFacts)
    previewer: DocumentPreviewer | None = None  # 文档 PDF 预览派生器
    # 当前进程消费组实例唯一标识
    ingest_consumer_nonce: uuid.UUID = field(default_factory=uuid.uuid4)
    vector_database: Database | None = None  # 独立向量库连接池；同库时复用主库
    vector_milvus_client: AsyncMilvusClient | None = None  # Milvus 向量客户端
    tokens: CodexTokenClient | None = None  # 订阅账号令牌客户端

    @property
    def vector_db(self) -> Database:
        """返回知识库向量检索与写入使用的数据库连接池。"""
        return self.vector_database or self.database

    def external_parsers(self) -> tuple[ExternalParserBackend, ...]:
        """基于当前目录快照装配外部文档解析后端。"""
        return external_parsers(self.settings, self.catalog.snapshot())

    def ingest_group(self) -> StreamGroup:
        """返回摄取队列消费组与当前消费者身份。"""
        instance = self.settings.app_instance.strip() or self.settings.app_name
        return StreamGroup(
            stream=self.settings.ingest_stream,
            group=self.settings.ingest_group,
            consumer=f"{instance}:{self.ingest_consumer_nonce}",
        )


@dataclass(frozen=True)
class Container:
    """提供知识库服务进程内的全部长生命周期对象容器。"""

    settings: Settings
    database: Database
    cache: Cache
    idempotency: IdempotencyStore
    objectstore: ObjectStore  # 原件对象存储客户端
    stream: StreamLike  # 摄取任务消息流客户端
    sources: tuple[KnowledgeSource, ...]  # 已接入的知识来源列表
    embedder: Embedder  # 向量嵌入服务入口
    answerer: Answerer  # 对话问答能力入口
    reranker: Reranker  # 检索结果重排能力入口
    platform: httpx.AsyncClient  # 平台业务接口客户端
    catalog: CatalogCache  # 模型目录缓存
    responder: GuardedModel  # 对话回复模型调用入口
    # 启动后读取的库表结构信息
    schema: SchemaFacts = field(default_factory=SchemaFacts)
    previewer: DocumentPreviewer | None = None  # 文档 PDF 预览派生器
    # 当前进程消费组实例唯一标识
    ingest_consumer_nonce: uuid.UUID = field(default_factory=uuid.uuid4)
    skills: SkillCatalog | None = None
    identity: IdentityRefresher | None = None  # 委托身份续签入口
    vector_database: Database | None = None  # 独立向量库连接池；同库时复用主库
    vector_milvus_client: AsyncMilvusClient | None = None  # Milvus 向量客户端
    tokens: CodexTokenClient | None = None  # 订阅账号令牌客户端

    @property
    def vector_db(self) -> Database:
        """返回知识库向量检索与写入使用的数据库连接池。"""
        return self.vector_database or self.database

    def external_parsers(self) -> tuple[ExternalParserBackend, ...]:
        """基于当前目录快照装配外部文档解析后端。"""
        return external_parsers(self.settings, self.catalog.snapshot())

    def asr_config(self) -> FunAsrConfig | None:
        """读取当前目录快照中的语音识别配置。"""
        return resolve_asr(self.settings, self.catalog.snapshot())

    async def current_external_parsers(
        self,
    ) -> tuple[ExternalParserBackend, ...]:
        """刷新目录快照并返回当前外部文档解析后端。"""
        await self.catalog.refresh()
        return self.external_parsers()

    def ingest_group(self) -> StreamGroup:
        """返回摄取队列消费组与当前消费者身份。"""
        instance = self.settings.app_instance.strip() or self.settings.app_name
        return StreamGroup(
            stream=self.settings.ingest_stream,
            group=self.settings.ingest_group,
            consumer=f"{instance}:{self.ingest_consumer_nonce}",
        )

    def embedding_choice(self) -> tuple[str | None, int | None]:
        """返回当前可用的嵌入模型名称与向量维数。"""
        if not self.embedder.can_embed:
            return (None, None)
        return (self.embedder.model, self.embedder.dimensions)


def _build_database(settings: Settings) -> Database:
    """按配置创建关系数据库连接管理器。

    Args: settings。
    """
    return Database(
        dsn=settings.dsn(),
        profile=settings.db_pool_profile(),
        search_path=settings.db_schema,
        schema_translate_map=settings.db_schema_translate_map(
            (DB_SCHEMA, "platform")
        ),
    )


def _build_vector_database(
    settings: Settings, relational: Database
) -> Database | None:
    """按配置返回独立向量数据库连接池，同库部署时复用关系库，Milvus 时留空。

    Args: settings, relational。
    """
    if (
        settings.vector_engine == "milvus"
        and settings.has_dedicated_vector_db()
    ):
        return None
    if not settings.has_dedicated_vector_db():
        return relational
    return Database(
        dsn=settings.vector_dsn(),
        profile=settings.vector_pool_profile(),
        search_path=settings.vector_schema,
    )


def _build_vector_milvus_client(
    settings: Settings,
) -> AsyncMilvusClient | None:
    """在启用独立 Milvus 向量库时构建异步客户端。Args: settings。"""
    if (
        settings.vector_engine != "milvus"
        or not settings.has_dedicated_vector_db()
    ):
        return None
    return AsyncMilvusClient(
        dsn=settings.vector_dsn(),
        profile=settings.vector_pool_profile(),
        search_consistency_level=settings.vector_search_consistency,
    )


def build_container(
    settings: Settings,
    *,
    model_clients: ModelClientsFactory | None = None,
    identity: IdentityRefresher | None = None,
    cache: Cache | None = None,
) -> Container:
    """按配置装配并返回知识库运行时容器。

    Args: settings, model_clients, identity, cache。
    """
    resolved_cache = (
        Cache(url=settings.url(), timeout_s=settings.redis_timeout_s)
        if cache is None
        else cache
    )
    store = create_object_store(settings)
    platform = httpx.AsyncClient(
        base_url=settings.platform_base_url,
        timeout=settings.platform_timeout_s,
    )
    clients = (
        model_clients or ModelClientsFactory(origin=settings.llm_base_url)
    ).build(settings)
    catalog = clients.catalog
    chat_breaker = CircuitBreaker(
        name="knowledge:chat",
        failure_threshold=settings.model_breaker_failures,
        reset_after_s=settings.model_breaker_reset_s,
    )
    chat_adapter = _chat_adapter(settings, clients)
    database = _build_database(settings)
    vector_database = _build_vector_database(settings, database)
    vector_milvus_client = _build_vector_milvus_client(settings)
    responder = _build_responder(chat_adapter, chat_breaker, catalog)
    return Container(
        settings=settings,
        skills=_build_skills(settings),
        database=database,
        vector_database=vector_database,
        vector_milvus_client=vector_milvus_client,
        cache=resolved_cache,
        idempotency=IdempotencyStore.for_database_writes(
            resolved_cache, IDEMPOTENCY_NAMESPACE
        ),
        objectstore=store,
        stream=_build_stream(settings),
        platform=platform,
        sources=build_sources(SourceDeps(store=store, platform=platform)),
        embedder=_build_embedder(settings, catalog),
        catalog=catalog,
        tokens=clients.tokens,
        answerer=ResponderAnswerer(
            responder=responder,
            is_ready=lambda: chat_adapter.supports("chat"),
            refresh=catalog.refresh,
        ),
        reranker=_build_reranker(settings, catalog),
        responder=responder,
        previewer=build_previewer(
            settings.office_preview_enabled,
            settings.office_preview_command,
            settings.office_preview_timeout_s,
        ),
        identity=identity,
    )


def build_worker_container(
    settings: Settings,
    *,
    model_clients: ModelClientsFactory | None = None,
    cache: Cache | None = None,
) -> WorkerContainer:
    """按配置装配并返回知识库后台摄取 worker 专用容器。

    Args: settings, model_clients, cache。
    """
    resolved_cache = (
        Cache(url=settings.url(), timeout_s=settings.redis_timeout_s)
        if cache is None
        else cache
    )
    store = create_object_store(settings)
    clients = (
        model_clients or ModelClientsFactory(origin=settings.llm_base_url)
    ).build(settings)
    catalog = clients.catalog
    database = _build_database(settings)
    vector_database = _build_vector_database(settings, database)
    vector_milvus_client = _build_vector_milvus_client(settings)
    return WorkerContainer(
        settings=settings,
        database=database,
        vector_database=vector_database,
        vector_milvus_client=vector_milvus_client,
        cache=resolved_cache,
        objectstore=store,
        stream=_build_stream(settings),
        sources=build_sources(SourceDeps(store=store, platform=None)),
        embedder=_build_embedder(settings, catalog),
        catalog=catalog,
        tokens=clients.tokens,
        previewer=build_previewer(
            settings.office_preview_enabled,
            settings.office_preview_command,
            settings.office_preview_timeout_s,
        ),
    )


def _build_skills(settings: Settings) -> SkillCatalog | None:
    """按运行角色与配置加载技能目录。

    Args: settings。
    """
    if settings.app_role == ROLE_WORKER:
        return None
    if settings.skills_directory:
        return load_catalog(settings.skills_directory)
    return default_catalog()


def _build_stream(settings: Settings) -> RedisStream:
    """按运行角色装配摄取任务消息流客户端。

    Args: settings。
    """
    timeout_s = settings.redis_timeout_s
    is_worker = settings.app_role == ROLE_WORKER
    if is_worker:
        timeout_s = max(
            timeout_s, settings.ingest_block_ms / 1000 + STREAM_READ_MARGIN_S
        )
    return RedisStream(
        url=settings.url(), timeout_s=timeout_s, should_delete_on_ack=is_worker
    )


def _build_embedder(settings: Settings, catalog: CatalogCache) -> Embedder:
    """装配按模型目录解析端点的向量嵌入入口。

    Args: settings, catalog。
    """
    return CatalogEmbedder(
        CatalogTransport(
            catalog, settings.embedding_endpoint, settings.embedding_timeout_s
        ),
        settings.embedding_max_input_tokens,
    )


def _chat_adapter(
    settings: Settings, clients: ModelClients
) -> CatalogChatAdapter:
    """装配对话档模型适配器。

    Args: settings, clients。
    """
    return CatalogChatAdapter(
        deps=AdapterDeps(
            settings=settings, catalog=clients.catalog, tokens=clients.tokens
        )
    )


def _rerank_endpoint(
    settings: Settings, catalog: CatalogCache
) -> RerankEndpoint | None:
    """从模型目录获取当前重排服务端点。

    Args: settings, catalog。
    """
    return catalog.snapshot().rerank_endpoint(
        PURPOSE_RERANK, timeout_s=settings.rerank_timeout_s
    )


def _build_reranker(settings: Settings, catalog: CatalogCache) -> Reranker:
    """装配检索结果重排入口。

    Args: settings, catalog。
    """
    return build_reranker(
        DynamicRerankAdapter(
            resolve=lambda: _rerank_endpoint(settings, catalog),
            refresh=catalog.refresh,
        ),
        CircuitBreaker(
            name="knowledge:rerank",
            failure_threshold=settings.model_breaker_failures,
            reset_after_s=settings.model_breaker_reset_s,
        ),
        refresh=catalog.refresh,
    )


def _build_responder(
    adapter: CatalogChatAdapter,
    breaker: CircuitBreaker,
    catalog: CatalogCache,
) -> GuardedModel:
    """装配对话回复模型调用入口。

    Args: adapter, breaker, catalog。
    """

    async def source(choice: ModelChoice) -> BaseChatModel:
        """刷新目录并构建当前对话模型实例。

        Args: choice。
        """
        await catalog.refresh()
        if not adapter.supports("chat"):
            raise ModelDisabled("这套部署没有接对话档")
        return await adapter.build(choice)

    return GuardedModel(
        source=source,
        breaker=breaker,
        rewire=CodexRewire(is_codex=lambda _profile: adapter.is_codex_now()),
    )

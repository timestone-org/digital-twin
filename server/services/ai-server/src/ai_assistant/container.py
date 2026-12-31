"""装配 AI 助手进程内的全部长生命周期协作对象。"""

from dataclasses import dataclass

from ai_assistant.apps.chat.services.perception.attachments import (
    AttachmentParser,
)
from ai_assistant.apps.chat.skills import (
    SkillCatalog,
    default_catalog,
    load_catalog,
)
from ai_assistant.llm import (
    DEFAULT_PROFILE,
    AdapterDeps,
    EmbeddingAdapter,
    GuardedModel,
    ModelRegistry,
    build_openai_embedding,
)
from ai_assistant.llm.breakers import BreakerBook
from ai_assistant.llm.codex import CodexRewire
from ai_assistant.llm.logins import PlatformLogins
from ai_assistant.llm.workflow import build_workflow_model
from ai_assistant.settings import DB_SCHEMA, Settings
from ai_assistant.upstream import (
    AuthClient,
    DelegatedIdentity,
    KnowledgeClient,
    McpCatalog,
    McpClient,
    McpServer,
    PlatformClient,
)
from ai_server.model_runtime import ModelClientsFactory
from lib.cache import Cache
from lib.db import AsyncMilvusClient, Database
from lib.idempotency import IdempotencyStore
from lib.resilience import CircuitBreaker
from llmcore import CatalogCache

IDEMPOTENCY_NAMESPACE = "ai-assistant"  # 幂等记录命名空间


@dataclass(frozen=True)
class Container:
    """提供 AI 助手进程内的全部长生命周期对象容器。"""

    settings: Settings
    database: Database
    cache: Cache
    idempotency: IdempotencyStore
    attachments: AttachmentParser
    model: GuardedModel | None  # 模型调用入口；未启用时为 None
    platform: PlatformClient  # 平台业务接口客户端
    auth: AuthClient  # 委托身份续签客户端
    models: ModelRegistry  # 可用模型注册表
    mcp: McpCatalog  # 外部 MCP 工具目录
    logins: PlatformLogins  # 模型供应商登录态查询入口
    embedder: EmbeddingAdapter | None  # 向量嵌入客户端；未配置时为 None
    knowledge: KnowledgeClient | None  # 知识库只读客户端；未配置时为 None
    catalog: CatalogCache  # 模型目录缓存
    workflow_model: GuardedModel
    skills: SkillCatalog | None = None
    identity: DelegatedIdentity | None = None
    vector_client: AsyncMilvusClient | None = None  # 长期记忆独立 Milvus 客户端


def _build_database(settings: Settings) -> Database:
    """按配置创建数据库连接管理器。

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


def _build_model(
    settings: Settings, registry: ModelRegistry, *, is_catalog_on: bool
) -> GuardedModel | None:
    """按配置与模型目录装配模型调用入口。

    Args: settings, registry, is_catalog_on。
    """
    if not is_catalog_on and not registry.adapters():
        return None
    return GuardedModel(
        source=registry.resolve,
        is_streaming=settings.model_stream_enabled,
        rewire=CodexRewire(is_codex=registry.is_codex),
        breaker=_breaker_of(settings, DEFAULT_PROFILE, "chat"),
        breakers=BreakerBook(
            lambda profile, kind: _breaker_of(settings, profile, kind)
        ),
    )


def _breaker_of(settings: Settings, profile: str, kind: str) -> CircuitBreaker:
    """为指定档位与用途创建熔断器。

    Args: settings, profile, kind。
    """
    return CircuitBreaker(
        name=f"model:{profile}:{kind}",
        failure_threshold=settings.model_breaker_failures,
        reset_after_s=settings.model_breaker_reset_s,
    )


def _build_mcp(settings: Settings) -> McpCatalog:
    """按配置装配外部 MCP 工具目录。

    Args: settings。
    """
    servers = tuple(
        McpServer(
            name=str(one["name"]),
            url=str(one["url"]),
            is_auth_required=bool(one.get("is_auth_required")),
        )
        for one in settings.mcp_server_list()
    )
    return McpCatalog(
        client=McpClient(timeout_s=settings.mcp_timeout_s),
        servers=servers,
        tokens=settings.mcp_token_map(),
        breakers={
            one.name: CircuitBreaker(
                name=f"mcp:{one.name}",
                failure_threshold=settings.mcp_breaker_failures,
                reset_after_s=settings.mcp_breaker_reset_s,
            )
            for one in servers
        },
    )


def build_container(
    settings: Settings,
    *,
    model_clients: ModelClientsFactory | None = None,
    cache: Cache | None = None,
) -> Container:
    """按配置装配并返回 AI 助手运行时容器。

    Args: settings, model_clients, cache。
    """
    resolved_cache = (
        Cache(url=settings.url(), timeout_s=settings.redis_timeout_s)
        if cache is None
        else cache
    )
    clients = (model_clients or ModelClientsFactory()).build(settings)
    adapter_deps = AdapterDeps(
        settings=settings, tokens=clients.tokens, catalog=clients.catalog
    )
    registry = ModelRegistry(adapter_deps)
    auth = AuthClient(
        base_url=settings.auth_base_url,
        service_key=settings.edge_service_key.get_secret_value(),
        timeout_s=settings.auth_timeout_s,
    )
    identity = DelegatedIdentity(auth)
    return Container(
        settings=settings,
        skills=(
            load_catalog(settings.skills_directory, settings.skills_routes_file)
            if settings.skills_directory or settings.skills_routes_file
            else default_catalog()
        ),
        database=_build_database(settings),
        cache=resolved_cache,
        idempotency=IdempotencyStore.for_database_writes(
            resolved_cache, IDEMPOTENCY_NAMESPACE
        ),
        attachments=AttachmentParser(),
        model=_build_model(settings, registry, is_catalog_on=True),
        workflow_model=build_workflow_model(
            settings, clients.catalog, clients.tokens
        ),
        platform=PlatformClient(
            base_url=settings.platform_base_url,
            timeout_s=settings.platform_timeout_s,
            identity=identity,
        ),
        auth=auth,
        models=registry,
        mcp=_build_mcp(settings),
        logins=PlatformLogins(tokens=clients.tokens),
        embedder=build_openai_embedding(adapter_deps),
        knowledge=_build_knowledge(settings, identity),
        catalog=clients.catalog,
        identity=identity,
        vector_client=_build_vector_client(settings),
    )


def _build_vector_client(settings: Settings) -> AsyncMilvusClient | None:
    """在启用独立 Milvus 向量库时装配长期记忆异步客户端。Args: settings。"""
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


def _build_knowledge(
    settings: Settings, identity: DelegatedIdentity
) -> KnowledgeClient | None:
    """按配置装配知识库只读客户端；未配置地址时返回 None。

    Args: settings, identity。
    """
    if not settings.knowledge_base_url.strip():
        return None
    return KnowledgeClient(
        base_url=settings.knowledge_base_url,
        timeout_s=settings.knowledge_timeout_s,
        identity=identity,
    )

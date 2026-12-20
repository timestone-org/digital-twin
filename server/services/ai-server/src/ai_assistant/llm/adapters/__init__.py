"""模型适配器装配入口，负责将模型目录供应商与默认配置装配为模型适配器。"""

from collections.abc import Callable
from dataclasses import dataclass

from ai_assistant.llm.adapters.codex_oauth import build_catalog_codex
from ai_assistant.llm.adapters.endpoint import (
    build_env_endpoint,
    endpoint_on,
    timeout_of,
)
from ai_assistant.llm.ports import (
    PROVIDER_KIND_CODEX_OAUTH,
    PROVIDER_KIND_OPENAI_COMPAT,
    PURPOSE_EMBEDDING,
    ModelAdapter,
    ModelKind,
)
from ai_assistant.settings import Settings
from llmcore import (
    EMPTY_CATALOG,
    MODEL_KIND_CHAT,
    CatalogSource,
    ChatEndpoint,
    CodexOAuthAdapter,
    DynamicEmbeddingAdapter,
    EmbeddingAdapter,
    EmbeddingEndpoint,
    ModelCatalog,
    OpenAiCompatAdapter,
    ProviderSpec,
    TokenSource,
)


@dataclass(frozen=True)
class AdapterDeps:
    """模型适配器装配依赖项。"""

    settings: Settings
    tokens: TokenSource | None = None
    catalog: CatalogSource | None = None


# 供应商适配器装配函数类型
ProviderAdapterBuilder = Callable[
    [ProviderSpec, AdapterDeps], ModelAdapter | None
]


def _endpoint(provider: ProviderSpec, deps: AdapterDeps) -> ModelAdapter:
    """装配 OpenAI 兼容端点模型适配器。

    Args: provider, deps。
    """
    catalog = deps.catalog
    provider_id = provider.id

    def resolve(kind: ModelKind) -> ChatEndpoint | None:
        """按模型用途解析当前端点配置。

        Args: kind。
        """
        if catalog is None:  # pragma: no cover  # 仅装入目录时调用
            return None
        snapshot = catalog.snapshot()
        live = snapshot.provider(provider_id) or provider
        return endpoint_on(live, kind, snapshot, deps.settings)

    return OpenAiCompatAdapter(
        resolve=resolve,
        label=provider.name,
        models=tuple(one.name for one in provider.models_of(MODEL_KIND_CHAT)),
        id=provider.id,
    )


def _codex(provider: ProviderSpec, deps: AdapterDeps) -> ModelAdapter | None:
    """装配订阅账号模型适配器。

    Args: provider, deps。
    """
    catalog = deps.catalog.snapshot() if deps.catalog else EMPTY_CATALOG
    return build_catalog_codex(provider, deps.settings, deps.tokens, catalog)


KIND_BUILDERS: dict[str, ProviderAdapterBuilder] = {  # 接入形态到装配函数映射
    PROVIDER_KIND_OPENAI_COMPAT: _endpoint,
    PROVIDER_KIND_CODEX_OAUTH: _codex,
}


def build_adapters(deps: AdapterDeps) -> tuple[ModelAdapter, ...]:
    """按当前目录顺序装配可用的对话模型适配器。

    Args: deps。
    """
    listed: list[ModelAdapter] = []
    covered: set[str] = set()
    for provider in _providers(deps.catalog):
        make = KIND_BUILDERS.get(provider.kind)
        if make is None:
            continue
        made = make(provider, deps)
        if made is None:
            continue
        listed.append(made)
        covered.add(provider.kind)
    listed.extend(_env_adapters(deps, covered))
    return tuple(listed)


def build_openai_embedding(deps: AdapterDeps) -> EmbeddingAdapter | None:
    """构建嵌入模型适配器，未配置目录与环境变量时返回空。

    Args: deps。
    """
    if deps.catalog is None and deps.settings.embedding_endpoint() is None:
        return None
    catalog = deps.catalog
    return DynamicEmbeddingAdapter(
        resolve=lambda: resolve_embedding_endpoint(deps),
        refresh=None if catalog is None else catalog.refresh,
    )


def resolve_embedding_endpoint(deps: AdapterDeps) -> EmbeddingEndpoint | None:
    """解析当前嵌入模型端点，优先使用目录配置。

    Args: deps。
    """
    if deps.catalog is not None:
        from_catalog = deps.catalog.snapshot().embedding_endpoint(
            PURPOSE_EMBEDDING,
            timeout_s=(
                deps.settings.embedding_timeout_s
                or deps.settings.model_timeout_s
            ),
        )
        if from_catalog is not None:
            return from_catalog
    return deps.settings.embedding_endpoint()


def _providers(catalog: CatalogSource | None) -> tuple[ProviderSpec, ...]:
    """返回当前目录中启用的供应商列表。

    Args: catalog。
    """
    if catalog is None:
        return ()
    snapshot: ModelCatalog = catalog.snapshot()
    return snapshot.enabled_providers()


def _env_adapters(deps: AdapterDeps, covered: set[str]) -> list[ModelAdapter]:
    """在目录未覆盖端点形态时装配环境变量默认适配器。

    Args: deps, covered。
    """
    if PROVIDER_KIND_OPENAI_COMPAT in covered:
        return []
    made = build_env_endpoint(deps.settings)
    return [] if made is None else [made]


__all__ = [
    "KIND_BUILDERS",
    "AdapterDeps",
    "CodexOAuthAdapter",
    "OpenAiCompatAdapter",
    "ProviderAdapterBuilder",
    "build_adapters",
    "build_openai_embedding",
    "resolve_embedding_endpoint",
    "timeout_of",
]

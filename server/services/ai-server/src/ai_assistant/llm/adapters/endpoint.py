"""OpenAI 兼容端点模型解析与适配器装配模块。"""

from ai_assistant.llm.ports import (
    DEFAULT_PROFILE,
    PURPOSE_OF_KIND,
    ModelKind,
)
from ai_assistant.settings import Settings
from llmcore import (
    MODEL_KIND_CHAT,
    ChatEndpoint,
    ModelCatalog,
    ModelSpec,
    OpenAiCompatAdapter,
    ProviderSpec,
)


def timeout_of(settings: Settings, kind: ModelKind) -> float:
    """返回指定模型用途的调用超时时间。

    Args: settings, kind。
    """
    if kind == "vision" and settings.vision_timeout_s is not None:
        return settings.vision_timeout_s
    return settings.model_timeout_s


def model_for(
    provider: ProviderSpec, kind: ModelKind, catalog: ModelCatalog
) -> ModelSpec | None:
    """选择供应商下满足指定用途的模型。

    Args: provider, kind, catalog。
    """
    assigned = catalog.assigned(PURPOSE_OF_KIND[kind])
    if assigned is not None and assigned.provider_id == provider.id:
        named = provider.model_named(assigned.model_name)
        if named is not None and _fits(named, kind):
            return named
    return next(
        (
            one
            for one in provider.models_of(MODEL_KIND_CHAT)
            if _fits(one, kind)
        ),
        None,
    )


def endpoint_on(
    provider: ProviderSpec,
    kind: ModelKind,
    catalog: ModelCatalog,
    settings: Settings,
) -> ChatEndpoint | None:
    """解析供应商指定用途的端点配置。

    Args: provider, kind, catalog, settings。
    """
    model = model_for(provider, kind, catalog)
    if model is None:
        return None
    return catalog.endpoint_on(
        provider, model, timeout_s=timeout_of(settings, kind)
    )


def build_env_endpoint(settings: Settings) -> OpenAiCompatAdapter | None:
    """按环境变量默认配置装配端点适配器，未配置时返回空。

    Args: settings。
    """
    if settings.endpoint_of("chat") is None:
        return None
    return OpenAiCompatAdapter(
        resolve=settings.endpoint_of,
        label="按量计费端点",
        models=(settings.model_chat,),
        id=DEFAULT_PROFILE,
    )


def _fits(model: ModelSpec, kind: ModelKind) -> bool:
    """判断模型是否满足指定用途要求。

    Args: model, kind。
    """
    if model.kind != MODEL_KIND_CHAT:
        return False
    return kind != "vision" or model.has_vision

"""订阅账号模型适配器装配模块。"""

from ai_assistant.llm.adapters.endpoint import model_for
from ai_assistant.llm.ports import CODEX_EFFORTS, MODEL_KINDS
from ai_assistant.settings import Settings
from llmcore import (
    EMPTY_CATALOG,
    MODEL_KIND_CHAT,
    CodexOAuthAdapter,
    ModelCatalog,
    ProviderSpec,
    TokenSource,
    effort_of,
)

ORIGINATOR = "digitaltwin-assistant"  # 请求头来源标识


def build_catalog_codex(
    provider: ProviderSpec,
    settings: Settings,
    tokens: TokenSource | None,
    catalog: ModelCatalog = EMPTY_CATALOG,
) -> CodexOAuthAdapter | None:
    """将目录中的订阅账号供应商装配为适配器，未接入凭据时返回空。

    Args: provider, settings, tokens, catalog。
    """
    if tokens is None:
        return None
    return CodexOAuthAdapter(
        id=provider.id,
        label=provider.name,
        models=tuple(one.name for one in provider.models_of(MODEL_KIND_CHAT)),
        default_effort=(
            effort_of(provider.options, CODEX_EFFORTS)
            or settings.codex_reasoning_effort
        ),
        timeout_s=settings.model_timeout_s,
        tokens=tokens,
        originator=ORIGINATOR,
        efforts=CODEX_EFFORTS,
        models_by_kind={
            kind: model.name
            for kind in MODEL_KINDS
            if (model := model_for(provider, kind, catalog)) is not None
        },
    )

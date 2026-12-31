"""装配工作流助手独立使用的对话模型。"""

from langchain_core.language_models import BaseChatModel

from ai_assistant.llm.ports import PURPOSE_WORKFLOW
from ai_assistant.settings import Settings
from lib.resilience import CircuitBreaker
from llmcore import (
    CODEX_EFFORTS,
    MODEL_KIND_CHAT,
    PROVIDER_KIND_CODEX_OAUTH,
    CatalogSource,
    CodexOAuthAdapter,
    ModelChoice,
    ModelDisabled,
    OpenAiCompatAdapter,
    TokenSource,
    effort_of,
)
from llmcore.guard import GuardedModel

_MODEL_BUDGET_S = 120.0  # 工作流模型单次超时上限（秒）
# 未分配可用模型时的提示文案
_MODEL_NOT_ASSIGNED = "请在系统管理 → 模型管理 → 工作流助手分配可用的对话模型"


def build_workflow_model(
    settings: Settings, catalog: CatalogSource, tokens: TokenSource
) -> GuardedModel:
    """装配工作流助手专属对话模型。

    Args: settings, catalog, tokens。
    """
    timeout_s = min(settings.model_timeout_s, _MODEL_BUDGET_S)

    async def source(choice: ModelChoice) -> BaseChatModel:
        """按选择解析工作流助手当前绑定的模型实例。

        Args: choice。
        """
        await catalog.refresh()
        snapshot = catalog.snapshot()
        found = snapshot.resolve(PURPOSE_WORKFLOW)
        if found is None or found.model.kind != MODEL_KIND_CHAT:
            raise ModelDisabled(_MODEL_NOT_ASSIGNED)
        provider, model = found.provider, found.model
        if provider.kind == PROVIDER_KIND_CODEX_OAUTH:
            return await CodexOAuthAdapter(
                id=provider.id,
                label=provider.name,
                models=(model.name,),
                default_effort=(
                    effort_of(provider.options, CODEX_EFFORTS)
                    or settings.codex_reasoning_effort
                ),
                timeout_s=timeout_s,
                tokens=tokens,
                originator="digitaltwin-workflow",
            ).build(choice)
        endpoint = snapshot.endpoint_on(provider, model, timeout_s=timeout_s)
        if (
            endpoint is None
            or not endpoint.base_url
            or not endpoint.api_key.get_secret_value()
        ):
            raise ModelDisabled(_MODEL_NOT_ASSIGNED)
        return await OpenAiCompatAdapter(
            resolve=lambda _: endpoint,
            label=provider.name,
            models=(model.name,),
            id=provider.id,
        ).build(choice)

    return GuardedModel(
        source=source,
        breaker=CircuitBreaker(
            name="workflow-proposal",
            failure_threshold=settings.model_breaker_failures,
            reset_after_s=settings.model_breaker_reset_s,
        ),
    )

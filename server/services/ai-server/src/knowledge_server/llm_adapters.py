"""知识库模型接入形态注册与对话档适配器解析。"""

from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Protocol, runtime_checkable

from langchain_core.language_models import BaseChatModel

from knowledge_server.llm_purposes import PURPOSE_CHAT
from knowledge_server.settings import Settings
from lib.logging import get_logger
from llmcore import (
    CODEX_EFFORTS,
    PROVIDER_KIND_CODEX_OAUTH,
    PROVIDER_KIND_OPENAI_COMPAT,
    CatalogSource,
    CodexOAuthAdapter,
    ModelCatalog,
    ModelChoice,
    ModelKind,
    OpenAiCompatAdapter,
    Resolved,
    TokenSource,
    effort_of,
)

_logger = get_logger("knowledge.llm.adapters")

ORIGINATOR = "digitaltwin-knowledge"  # 请求来源标识
DEFAULT_EFFORT = "medium"  # 未指定推理档位时的默认值
ENV_LABEL = "知识库对话档"  # 环境变量回退档展示名称


@runtime_checkable
class ChatAdapter(Protocol):
    """对话模型适配器协议。"""

    def supports(self, kind: ModelKind) -> bool:
        """判断适配器是否支持指定模型类型。Args: kind。"""
        ...

    async def build(self, choice: ModelChoice) -> BaseChatModel:
        """根据模型选择构造可调用对话模型。Args: choice。"""
        ...


@dataclass(frozen=True)
class AdapterDeps:
    """构建对话适配器所需的运行依赖。"""

    settings: Settings
    catalog: CatalogSource
    # 订阅账号令牌来源，未接入时为 None
    tokens: TokenSource | None = None


# 模型目录条目到对话适配器的构建函数类型
ChatAdapterBuilder = Callable[
    [ModelCatalog, Resolved, AdapterDeps], ChatAdapter | None
]


def _endpoint(
    snapshot: ModelCatalog, found: Resolved, deps: AdapterDeps
) -> ChatAdapter | None:
    """构建按量计费端点对话适配器。

    Args: snapshot, found, deps。
    """
    endpoint = snapshot.endpoint_on(
        found.provider, found.model, timeout_s=deps.settings.model_timeout_s
    )
    if endpoint is None:
        return None
    if found.model.knowledge_reasoning_effort is not None:
        endpoint = replace(
            endpoint,
            extra_body={
                **(endpoint.extra_body or {}),
                "reasoning_effort": found.model.knowledge_reasoning_effort,
            },
        )
    return OpenAiCompatAdapter(
        resolve=lambda _kind: endpoint,
        label=found.provider.name,
        models=(found.model.name,),
        id=found.provider.id,
    )


def _codex(
    snapshot: ModelCatalog, found: Resolved, deps: AdapterDeps
) -> ChatAdapter | None:
    """构建订阅账号对话适配器。

    Args: snapshot, found, deps。
    """
    del snapshot
    if deps.tokens is None:
        return None
    return CodexOAuthAdapter(
        id=found.provider.id,
        label=found.provider.name,
        models=(found.model.name,),
        default_effort=(
            found.model.knowledge_reasoning_effort
            or effort_of(found.provider.options, CODEX_EFFORTS)
            or DEFAULT_EFFORT
        ),
        timeout_s=deps.settings.model_timeout_s,
        tokens=deps.tokens,
        originator=ORIGINATOR,
    )


# 接入形态到适配器构建函数的映射
KIND_BUILDERS: dict[str, ChatAdapterBuilder] = {
    PROVIDER_KIND_OPENAI_COMPAT: _endpoint,
    PROVIDER_KIND_CODEX_OAUTH: _codex,
}


@dataclass(frozen=True)
class CatalogChatAdapter:
    """按模型目录动态解析并代理当前对话适配器。"""

    deps: AdapterDeps

    def current(self) -> ChatAdapter | None:
        """返回当前生效的对话适配器，无可用配置时返回 None。"""
        snapshot = self.deps.catalog.snapshot()
        found = snapshot.resolve(PURPOSE_CHAT)
        if found is None:
            return _env_adapter(self.deps.settings)
        make = KIND_BUILDERS.get(found.provider.kind)
        if make is None:
            _logger.warning(
                "llm_provider_kind_unsupported",
                "分配到了这一侧接不了的接入形态，对话档如实缺席",
                kind=found.provider.kind,
            )
            return None
        return make(snapshot, found, self.deps)

    def is_codex_now(self) -> bool:
        """判断当前生效的对话适配器是否为订阅账号形态。"""
        return isinstance(self.current(), CodexOAuthAdapter)

    def supports(self, kind: ModelKind) -> bool:
        """判断当前是否支持指定模型档位。

        Args: kind。
        """
        made = self.current()
        return made is not None and made.supports(kind)

    async def build(self, choice: ModelChoice) -> BaseChatModel:
        """按指定模型选择构建对话模型实例。

        Args: choice。
        """
        made = self.current()
        if made is None:  # pragma: no cover  # supports 为假时不会调用
            raise ValueError("这一档没有装得出的对话模型")
        return await made.build(choice)


def _env_adapter(settings: Settings) -> ChatAdapter | None:
    """按环境变量配置构建回退对话适配器。

    Args: settings。
    """
    endpoint = settings.chat_endpoint()
    if endpoint is None:
        return None
    return OpenAiCompatAdapter(
        resolve=lambda _kind: endpoint,
        label=ENV_LABEL,
        models=(endpoint.model,),
    )

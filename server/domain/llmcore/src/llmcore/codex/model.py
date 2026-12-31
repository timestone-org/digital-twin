"""提供订阅账号对话模型的构造入口。"""

from typing import Any

from langchain_core.language_models import BaseChatModel

from llmcore.codex.streaming import CodexChatModel


def build_codex_model(
    *,
    model: str,
    token_provider: object,
    effort: str,
    timeout_s: float,
    originator: str,
) -> BaseChatModel:
    """按模型代号与推理档位构造订阅账号对话模型。

    Args: model, token_provider, effort, timeout_s, originator。
    """
    extra: dict[str, Any] = {
        "token_provider": token_provider,
        "originator": originator,
        "reasoning": {"effort": effort, "summary": "auto"},
        "include": ["reasoning.encrypted_content"],
    }
    return CodexChatModel(
        model=model,
        timeout=timeout_s,
        max_retries=0,
        **extra,
    )

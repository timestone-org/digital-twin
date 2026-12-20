"""提供按档位解析端点的 OpenAI 兼容对话模型适配器。"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from langchain_core.language_models import BaseChatModel

from llmcore.endpoints import ChatEndpoint
from llmcore.ports import (
    DEFAULT_PROFILE,
    ModelChoice,
    ModelKind,
    ModelProfile,
)
from llmcore.reasoning import ReasoningChatOpenAI

# 按模型档位解析对话端点
EndpointResolver = Callable[[ModelKind], ChatEndpoint | None]


@dataclass(frozen=True)
class OpenAiCompatAdapter:
    """按端点解析回调构造 OpenAI 兼容对话模型的适配器。"""

    resolve: EndpointResolver
    # 能力面展示名称与备选模型
    label: str
    models: tuple[str, ...]
    id: str = DEFAULT_PROFILE

    def supports(self, kind: ModelKind) -> bool:
        """判断当前适配器是否支持指定模型档位。

        Args: kind。
        """
        return self.resolve(kind) is not None

    async def build(self, choice: ModelChoice) -> BaseChatModel:
        """根据模型选择构造可调用的对话模型实例。

        Args: choice。
        """
        endpoint = self.resolve(choice.kind)
        if endpoint is None:  # pragma: no cover  # 不可达：由 supports 把关
            raise ValueError("这一档没有解得出的端点")
        return ReasoningChatOpenAI(
            base_url=endpoint.base_url,
            api_key=endpoint.api_key,
            model=endpoint.model,
            timeout=endpoint.timeout_s,
            extra_body=_body_for(endpoint, choice),
            max_retries=0,
            stream_usage=True,
        )

    def profile(self) -> ModelProfile:
        """返回当前适配器在能力面上的描述信息。"""
        endpoint = self.resolve("chat")
        return ModelProfile(
            id=self.id,
            label=self.label,
            is_ready=endpoint is not None,
            has_vision=self.supports("vision"),
            models=self.models if endpoint is None else (endpoint.model,),
            efforts=(),
        )


def _body_for(
    endpoint: ChatEndpoint, choice: ModelChoice
) -> dict[str, Any] | None:
    """根据推理档位覆盖已配置的请求体扩展字段。Args: endpoint, choice。"""
    if choice.effort is None:
        return endpoint.extra_body
    body = {**(endpoint.extra_body or {}), "reasoning_effort": choice.effort}
    if choice.effort != "none":
        return body
    if "enable_thinking" in body:
        body["enable_thinking"] = False
    template: object = body.get("chat_template_kwargs")
    if isinstance(template, dict) and "enable_thinking" in template:
        body["chat_template_kwargs"] = {**template, "enable_thinking": False}
    return body

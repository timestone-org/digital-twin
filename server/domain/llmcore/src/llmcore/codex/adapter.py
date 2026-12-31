"""提供订阅账号（codex_oauth）模型适配器与推理档位解析能力（ADR-0041）。"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from langchain_core.language_models import BaseChatModel

from llmcore.codex.model import build_codex_model
from llmcore.codex.tokens import StoredTokenProvider, TokenSource
from llmcore.errors import ModelRejected
from llmcore.ports import ModelChoice, ModelKind, ModelProfile

OPTION_DEFAULT_EFFORT = "default_effort"  # 默认推理档位配置键
CODEX_EFFORTS: tuple[str, ...] = ("low", "medium", "high", "xhigh")  # 推理档位
_KINDS: tuple[ModelKind, ...] = ("chat", "summary")  # 默认支持的模型用途


@dataclass(frozen=True)
class CodexOAuthAdapter:
    """描述单个订阅账号供应商并构造对应的对话模型。"""

    id: str
    label: str
    models: tuple[str, ...]
    # 未指定时使用的默认推理档位
    default_effort: str
    timeout_s: float
    tokens: TokenSource
    # 请求来源标识
    originator: str
    # 可选推理档位列表
    efforts: tuple[str, ...] = field(default=())
    models_by_kind: Mapping[ModelKind, str] | None = None

    def model_for(self, kind: ModelKind) -> str | None:
        """返回适用于指定用途的已登记模型名；不适用返回 None。

        Args: kind。
        """
        if self.models_by_kind is not None:
            model = self.models_by_kind.get(kind)
            return model if model in self.models else None
        return self.models[0] if self.models and kind in _KINDS else None

    def supports(self, kind: ModelKind) -> bool:
        """判断当前订阅账号是否支持指定用途。

        Args: kind。
        """
        return self.model_for(kind) is not None

    async def build(self, choice: ModelChoice) -> BaseChatModel:
        """获取可用凭据并构造对话模型实例。

        Args: choice。
        """
        model = self.model_for(choice.kind)
        if model is None:
            raise ModelRejected("这一路没有适用于当前用途的模型")
        seed = await self.tokens.usable(self.id)
        return build_codex_model(
            model=model,
            token_provider=StoredTokenProvider(self.tokens, self.id, seed=seed),
            effort=_resolve_effort(choice.effort, self.default_effort),
            timeout_s=self.timeout_s,
            originator=self.originator,
        )

    def profile(self) -> ModelProfile:
        """返回该订阅账号对外声明的模型能力描述。"""
        return ModelProfile(
            id=self.id,
            label=self.label,
            is_ready=True,
            has_vision=self.supports("vision"),
            models=self.models,
            efforts=self.efforts,
        )


def _resolve_effort(requested: str | None, default: str) -> str:
    """将请求的推理档位归一化到受支持集合。

    Args: requested, default。
    """
    if requested in CODEX_EFFORTS:
        return requested
    if requested == "none":
        return CODEX_EFFORTS[0]
    return default if default in CODEX_EFFORTS else CODEX_EFFORTS[0]


def effort_of(
    options: Mapping[str, Any] | None, allowed: tuple[str, ...]
) -> str | None:
    """从供应商配置中读取合法的默认推理档位；缺失或非法返回 None。

    Args: options, allowed。
    """
    if not options:
        return None
    found = options.get(OPTION_DEFAULT_EFFORT)
    if not isinstance(found, str) or found not in allowed:
        return None
    return found

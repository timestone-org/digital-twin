"""模型档位、接入形态与用途标识定义及通用端口再导出模块。"""

from llmcore import CODEX_EFFORTS, PROVIDER_KIND_OPENAI_COMPAT
from llmcore.ports import (
    DEFAULT_PROFILE,
    MODEL_KINDS,
    EmbeddingAdapter,
    ModelAdapter,
    ModelChoice,
    ModelKind,
    ModelProfile,
    ModelSource,
)

PROVIDER_KIND_CODEX_OAUTH = "codex_oauth"  # 订阅账号接入形态码

PURPOSE_CHAT = "assistant.chat"  # 对话用途码
PURPOSE_VISION = "assistant.vision"  # 看图用途码
PURPOSE_SUMMARY = "assistant.summary"  # 摘要用途码
PURPOSE_EMBEDDING = "assistant.embedding"  # 嵌入用途码
PURPOSE_WORKFLOW = "assistant.workflow"  # 工作流助手用途码
PURPOSE_OF_KIND: dict[ModelKind, str] = {  # 模型档位到用途码映射
    "chat": PURPOSE_CHAT,
    "vision": PURPOSE_VISION,
    "summary": PURPOSE_SUMMARY,
}

__all__ = [
    "CODEX_EFFORTS",
    "DEFAULT_PROFILE",
    "MODEL_KINDS",
    "PROVIDER_KIND_CODEX_OAUTH",
    "PROVIDER_KIND_OPENAI_COMPAT",
    "PURPOSE_CHAT",
    "PURPOSE_EMBEDDING",
    "PURPOSE_OF_KIND",
    "PURPOSE_SUMMARY",
    "PURPOSE_VISION",
    "EmbeddingAdapter",
    "ModelAdapter",
    "ModelChoice",
    "ModelKind",
    "ModelProfile",
    "ModelSource",
]

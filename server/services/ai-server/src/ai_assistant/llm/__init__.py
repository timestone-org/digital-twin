"""模型接入与调用接口再导出模块。"""

from ai_assistant.llm.adapters import (
    AdapterDeps,
    build_adapters,
    build_openai_embedding,
)
from ai_assistant.llm.ports import (
    DEFAULT_PROFILE,
    MODEL_KINDS,
    EmbeddingAdapter,
    ModelAdapter,
    ModelChoice,
    ModelKind,
    ModelProfile,
    ModelSource,
)
from ai_assistant.llm.registry import ModelRegistry
from llmcore import (
    DeltaChannel,
    DeltaSink,
    ModelDisabled,
    ModelRejected,
    ModelUnavailable,
)
from llmcore.guard import GuardedModel

__all__ = [
    "DEFAULT_PROFILE",
    "MODEL_KINDS",
    "AdapterDeps",
    "DeltaChannel",
    "DeltaSink",
    "EmbeddingAdapter",
    "GuardedModel",
    "ModelAdapter",
    "ModelChoice",
    "ModelDisabled",
    "ModelKind",
    "ModelProfile",
    "ModelRegistry",
    "ModelRejected",
    "ModelSource",
    "ModelUnavailable",
    "build_adapters",
    "build_openai_embedding",
]

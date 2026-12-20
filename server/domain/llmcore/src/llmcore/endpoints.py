"""定义对话、嵌入与重排模型端点的连接参数结构。"""

from dataclasses import dataclass
from typing import Any

from pydantic import SecretStr


@dataclass(frozen=True)
class ChatEndpoint:
    """对话或视觉模型端点的连接参数。"""

    base_url: str
    api_key: SecretStr
    model: str
    timeout_s: float
    # 透传的额外请求体参数
    extra_body: dict[str, Any] | None = None


@dataclass(frozen=True)
class EmbeddingEndpoint:
    """嵌入模型端点的连接参数。"""

    base_url: str
    api_key: SecretStr
    model: str
    timeout_s: float
    dimensions: int
    source_dimensions: int | None = None


@dataclass(frozen=True)
class RerankEndpoint:
    """重排模型端点的连接参数。"""

    base_url: str
    api_key: SecretStr
    model: str
    timeout_s: float
    # 端点方言标识
    dialect: str = ""

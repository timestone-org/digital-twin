"""定义嵌入批次结果及向量空间标识计算函数。"""

import hashlib
import json
from dataclasses import dataclass


@dataclass(frozen=True)
class EmbeddingBatch:
    """承载附带空间标识与模型名的批量嵌入向量。"""

    identity: str
    model: str
    vectors: list[list[float]]


def embedding_identity(
    origin: str,
    model: str,
    dimensions: int,
    source: str,
    *,
    source_dimensions: int | None = None,
) -> str:
    """计算不包含凭据的向量空间标识。

    Args: origin, model, dimensions, source, source_dimensions。
    """
    signature = [origin.rstrip("/"), model, dimensions, source]
    if source_dimensions is not None:
        signature.extend(("matryoshka-prefix-v1", source_dimensions))
    return hashlib.sha256(json.dumps(signature).encode()).hexdigest()

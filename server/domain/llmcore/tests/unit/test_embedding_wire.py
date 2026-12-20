"""向量批次校验拒绝空值、非有限数与多余字段。"""

import pytest
from pydantic import ValidationError

from llmcore.embedding_wire import EmbeddingRequest, EmbeddingResult, Space

SPACE = "a" * 64  # 测试用向量空间签名


def test_space_cannot_carry_endpoint_credentials() -> None:
    """验证向量空间模型拒绝夹带端点凭据字段。"""
    with pytest.raises(ValidationError):
        Space.model_validate({"signature": SPACE, "api_key": "fixture"})


@pytest.mark.parametrize("texts", [[], [""], ["x"] * 33, ["x" * 16385]])
def test_reject_invalid_batches(texts: list[str]) -> None:
    """验证嵌入请求拒绝空批、空串与超限输入。

    Args: texts。
    """
    with pytest.raises(ValidationError):
        EmbeddingRequest(signature=SPACE, texts=texts)


@pytest.mark.parametrize(
    "vectors", [[], [[]], [[float("nan")]], [[float("inf")]]]
)
def test_reject_invalid_results(vectors: list[list[float]]) -> None:
    """验证嵌入结果拒绝空向量与非有限数值。

    Args: vectors。
    """
    with pytest.raises(ValidationError):
        EmbeddingResult(signature=SPACE, vectors=vectors)


def test_roundtrip_retains_vector_order_and_signature() -> None:
    """验证嵌入结果往返序列化后保留顺序与空间签名。"""
    result = EmbeddingResult(signature=SPACE, vectors=[[3.0, 4.0], [0.0, 1.0]])
    assert (
        EmbeddingResult.model_validate_json(result.model_dump_json()) == result
    )
    assert (
        EmbeddingRequest(signature=SPACE, texts=["x"] * 32).signature == SPACE
    )

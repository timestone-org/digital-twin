"""验证嵌入模型适配器的配置回落、鉴权校验与输出维度校验契约。"""

from dataclasses import dataclass

import pytest
from pydantic import SecretStr

from ai_assistant.llm.adapters import AdapterDeps, build_openai_embedding
from ai_assistant.settings import Settings
from llmcore.openai_embedding import (
    EmbeddingShapeChanged,
    OpenAiCompatEmbeddingAdapter,
)

PLACEHOLDER = "placeholder"  # 测试用配置占位值
KEY = SecretStr("chat-key")  # 测试用对话端点密钥


def _settings(**overrides: object) -> Settings:
    """构造带占位默认值的测试配置。

    Args: overrides。
    """
    base: dict[str, object] = {
        "postgres_host": PLACEHOLDER,
        "postgres_user": PLACEHOLDER,
        "postgres_password": SecretStr(PLACEHOLDER),
        "postgres_db": PLACEHOLDER,
        "redis_host": PLACEHOLDER,
        "edge_signing_secret": SecretStr("0" * 32),
        "edge_service_key": SecretStr("0" * 32),
        "model_enabled": True,
        "model_api_key": KEY,
        **overrides,
    }
    return Settings(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


@dataclass
class FakeData:
    """模拟单条嵌入向量响应项。"""

    embedding: list[float]
    index: int = 0


@dataclass
class FakeAnswer:
    """模拟嵌入接口响应体。"""

    data: list[FakeData]


@dataclass
class FakeEmbeddings:
    """模拟客户端嵌入子接口。"""

    answer: FakeAnswer

    async def create(self, *, model: str, input: list[str]) -> FakeAnswer:
        """返回预设的嵌入向量响应。

        Args: model, input。
        """
        assert model
        assert input
        return self.answer


@dataclass
class FakeClient:
    """模拟兼容 OpenAI 的嵌入客户端。"""

    embeddings: FakeEmbeddings


def test_no_model_name_means_this_route_is_not_wired() -> None:
    """验证未配置嵌入模型名时不构建嵌入适配器。"""
    assert build_openai_embedding(AdapterDeps(settings=_settings())) is None


def test_the_endpoint_falls_back_to_the_chat_one() -> None:
    """验证嵌入端点默认回落复用对话端点的密钥与配置。"""
    endpoint = _settings(embedding_model="embed-1").embedding_endpoint()
    assert endpoint is not None
    assert endpoint.api_key is KEY
    assert endpoint.model == "embed-1"


def test_its_own_endpoint_keeps_its_own_timeout() -> None:
    """验证嵌入端点使用独立的超时配置。"""
    endpoint = _settings(
        embedding_model="embed-1", embedding_timeout_s=7.0
    ).embedding_endpoint()
    assert endpoint is not None
    assert endpoint.timeout_s == 7.0


def test_another_vendors_endpoint_must_bring_its_own_key() -> None:
    """验证切换为其他端点地址时必须显式提供独立密钥。"""
    with pytest.raises(ValueError, match="ASSISTANT_EMBEDDING_API_KEY"):
        _settings(
            embedding_model="embed-1",
            embedding_base_url="https://another.example/v1",
        )


def test_the_same_endpoint_needs_no_second_key() -> None:
    """验证与对话端点同地址时无需重复配置密钥。"""
    settings = _settings(
        embedding_model="embed-1",
        embedding_base_url=_settings().model_base_url,
    )
    assert settings.embedding_endpoint() is not None


async def test_a_changed_dimension_is_refused_instead_of_stored() -> None:
    """验证返回向量维度与期望不符时拒绝并返回错误。"""
    adapter = OpenAiCompatEmbeddingAdapter(
        client=FakeClient(
            embeddings=FakeEmbeddings(
                answer=FakeAnswer(data=[FakeData(embedding=[1.0, 2.0])])
            )
        ),  # pyright: ignore[reportArgumentType]  # 理由：假件只实现用到的那一格
        model="embed-1",
        dimensions=3,
    )
    with pytest.raises(EmbeddingShapeChanged, match="2 维"):
        await adapter.embed(["一句话"])


async def test_a_matching_dimension_passes_through() -> None:
    """验证向量维度匹配时按顺序原样返回。"""
    adapter = OpenAiCompatEmbeddingAdapter(
        client=FakeClient(
            embeddings=FakeEmbeddings(
                answer=FakeAnswer(data=[FakeData(embedding=[1.0, 2.0, 3.0])])
            )
        ),  # pyright: ignore[reportArgumentType]  # 理由：假件只实现用到的那一格
        model="embed-1",
        dimensions=3,
    )
    assert await adapter.embed(["一句话"]) == [[1.0, 2.0, 3.0]]

"""嵌入的数值校验、分段保全与上游形状失败。"""

import json
import uuid
from collections.abc import Callable
from contextlib import asynccontextmanager
from typing import cast

import httpx
import pytest
from openai import AsyncOpenAI
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from ai_server.apps.llm_providers.models import LlmAssignment, LlmProvider
from ai_server.apps.point_embeddings import services as service
from lib.crypto import SecretCipher
from lib.db import Database
from llmcore.catalog import (
    Assignment,
    ModelCatalog,
    ModelSpec,
    ProviderSpec,
)
from llmcore.endpoints import EmbeddingEndpoint
from llmcore.openai_embedding import OpenAiCompatEmbeddingAdapter

PROFILE = service.PointEmbeddingProfile(  # 测试用嵌入配置
    EmbeddingEndpoint(
        base_url="https://embed.test/v1",
        api_key=SecretStr("test-only"),
        model="test-model",
        timeout_s=1,
        dimensions=2,
    ),
    "test-model-v1",
)


def adapter_for(
    handler: Callable[[httpx.Request], httpx.Response],
) -> OpenAiCompatEmbeddingAdapter:
    """构造使用指定模拟响应处理器的嵌入适配器。

    Args: handler。
    """
    client = AsyncOpenAI(
        api_key="test-only",
        base_url="https://embed.test/v1",
        max_retries=0,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )
    return OpenAiCompatEmbeddingAdapter(
        client=client, model="test-model", dimensions=2
    )


@pytest.mark.parametrize(
    "vector", [[], [0.0, 0.0], [float("nan"), 1.0], [float("inf"), 1.0]]
)
def test_invalid_vectors_are_rejected(vector: list[float]) -> None:
    """验证空向量、零向量及含非法数值的向量会被拒绝。

    Args: vector。
    """
    with pytest.raises(ValueError, match="嵌入向量"):
        service.normalized(vector)


def test_vector_normalization_preserves_direction() -> None:
    """验证向量归一化后保持方向并单位化长度。"""
    assert service.normalized([3.0, 4.0]) == [0.6, 0.8]


async def test_long_descriptions_are_split_and_pooled_without_losing_the_tail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证超长文本分段嵌入后聚合结果并保留尾部信息。

    Args: monkeypatch。
    """
    seen: list[str] = []

    def response(request: httpx.Request) -> httpx.Response:
        """记录输入片段并返回模拟向量响应。

        Args: request。
        """
        inputs = json.loads(request.content)["input"]
        seen.extend(inputs)
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "index": index,
                        "embedding": [1.0, 0.0] if index == 0 else [0.0, 1.0],
                    }
                    for index, _ in enumerate(inputs)
                ],
                "model": "test-model",
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            },
        )

    adapter = adapter_for(response)
    monkeypatch.setattr(service, "build_openai_embedding", lambda _: adapter)
    result = await service.embed_texts(PROFILE, ["温" * 256 + "压力"])
    assert seen == ["温" * 256, "压力"]
    assert result[0] == pytest.approx([0.70710678, 0.70710678])
    assert adapter.client.is_closed()


async def test_wrong_result_count_is_rejected_and_client_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证上游返回向量数量不匹配时报错并关闭客户端。

    Args: monkeypatch。
    """
    adapter = adapter_for(
        lambda _: httpx.Response(
            200,
            json={
                "data": [{"index": 0, "embedding": [1.0, 0.0]}],
                "model": "test-model",
            },
        )
    )
    monkeypatch.setattr(service, "build_openai_embedding", lambda _: adapter)
    with pytest.raises(ValueError, match="数量"):
        await service.embed_texts(PROFILE, ["温度", "压力"])
    assert adapter.client.is_closed()


def _catalog(
    *assignments: tuple[str, str, str], is_dedicated_enabled: bool = True
) -> ModelCatalog:
    """构造包含指定模型用途分配的测试模型目录。

    Args: assignments, is_dedicated_enabled。
    """
    providers = (
        ProviderSpec(
            id="p-kb",
            name="知识库供应商",
            kind="openai_compat",
            base_url="https://kb.test/v1",
            api_key=SecretStr("kb-key"),
            is_enabled=True,
            models=(
                ModelSpec(
                    name="embed-kb",
                    kind="embedding",
                    dimensions=1024,
                ),
            ),
        ),
        ProviderSpec(
            id="p-search",
            name="智能搜索供应商",
            kind="openai_compat",
            base_url="https://search.test/v1",
            api_key=SecretStr("search-key"),
            is_enabled=is_dedicated_enabled,
            models=(
                ModelSpec(
                    name="embed-search",
                    kind="embedding",
                    dimensions=512,
                ),
            ),
        ),
    )
    return ModelCatalog(
        version="v1",
        providers=providers,
        assignments=tuple(
            Assignment(
                purpose=purpose, provider_id=provider_id, model_name=model
            )
            for purpose, provider_id, model in assignments
        ),
    )


def test_resolve_profile_prefers_platform_and_falls_back() -> None:
    """验证模型档位解析优先选用专用配置并在缺失时回退。"""
    fallback = service.resolve_profile(
        _catalog(("knowledge.embedding", "p-kb", "embed-kb"))
    )
    assert fallback is not None
    assert fallback.purpose == "knowledge.embedding"
    assert fallback.provider_name == "知识库供应商"
    assert fallback.model_name == "embed-kb"
    assert fallback.dimensions == 1024
    assert fallback.is_fallback is True

    dedicated = service.resolve_profile(
        _catalog(
            ("knowledge.embedding", "p-kb", "embed-kb"),
            ("platform.embedding", "p-search", "embed-search"),
        )
    )
    assert dedicated is not None
    assert dedicated.purpose == "platform.embedding"
    assert dedicated.provider_name == "智能搜索供应商"
    assert dedicated.model_name == "embed-search"
    assert dedicated.dimensions == 512
    assert dedicated.is_fallback is False
    assert dedicated.signature != fallback.signature


def test_resolve_profile_skips_fallback_when_dedicated_disabled() -> None:
    """验证专用供应商被禁用时不回退到通用嵌入配置。"""
    resolved = service.resolve_profile(
        _catalog(
            ("knowledge.embedding", "p-kb", "embed-kb"),
            ("platform.embedding", "p-search", "embed-search"),
            is_dedicated_enabled=False,
        )
    )
    assert resolved is None


async def test_embed_texts_splits_large_input_into_bounded_sub_batches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量嵌入会将大输入拆分为受控大小的子批并关闭客户端。

    Args: monkeypatch。
    """
    batch_sizes: list[int] = []

    def response(request: httpx.Request) -> httpx.Response:
        """记录子批大小并返回等长模拟向量响应。

        Args: request。
        """
        inputs = json.loads(request.content)["input"]
        batch_sizes.append(len(inputs))
        return httpx.Response(
            200,
            json={
                "data": [
                    {"index": index, "embedding": [1.0, 0.0]}
                    for index, _ in enumerate(inputs)
                ],
                "model": "test-model",
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            },
        )

    adapter = adapter_for(response)
    monkeypatch.setattr(service, "build_openai_embedding", lambda _: adapter)
    texts = [f"点位-{index}" for index in range(25)]
    result = await service.embed_texts(PROFILE, texts)
    assert len(result) == 25
    assert batch_sizes == [10, 10, 5]
    assert adapter.client.is_closed()


class _SqliteDatabase:
    """在单测中为点位嵌入定向查库提供内存 SQLite 会话工厂。"""

    def __init__(self, maker: async_sessionmaker[AsyncSession]) -> None:
        """初始化异步会话工厂封装。Args: maker。"""
        self._maker = maker
        self.session_opens = 0

    @asynccontextmanager
    async def session(self):
        """产出带自动提交的测试异步会话并记录打开次数。"""
        self.session_opens += 1
        async with self._maker() as session:
            yield session
            await session.commit()


class _CountingCipher:
    """记录每次解密调用的加解密器包装。"""

    def __init__(self, secret: str) -> None:
        """初始化底层加解密器与解密计数。Args: secret。"""
        self._inner = SecretCipher(secret, label="point-test")
        self.decrypt_calls = 0

    def encrypt(self, raw: str) -> str:
        """加密测试密钥明文。Args: raw。"""
        return self._inner.encrypt(raw)

    def decrypt(self, cipher_text: str) -> str | None:
        """解密并累计解密调用次数。Args: cipher_text。"""
        self.decrypt_calls += 1
        return self._inner.decrypt(cipher_text)


@asynccontextmanager
async def _llm_sqlite_db():
    """构建仅包含模型目录表的内存 SQLite 数据库。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"platform": None}},
    )
    try:
        async with engine.begin() as conn:
            await conn.execute(text("""
                    CREATE TABLE llm_providers (
                        id CHAR(32) PRIMARY KEY,
                        name TEXT NOT NULL UNIQUE,
                        kind TEXT NOT NULL DEFAULT 'openai_compat',
                        base_url TEXT,
                        api_key_enc TEXT,
                        api_key_hint VARCHAR(16) NOT NULL DEFAULT '',
                        is_enabled BOOLEAN NOT NULL DEFAULT 1,
                        extra_body_json JSON,
                        options_json JSON,
                        models_json JSON NOT NULL DEFAULT '[]',
                        notes TEXT NOT NULL DEFAULT '',
                        updated_by TEXT,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL
                    )
                    """))
            await conn.execute(text("""
                    CREATE TABLE llm_assignments (
                        purpose TEXT PRIMARY KEY,
                        provider_id CHAR(32) NOT NULL
                            REFERENCES llm_providers(id),
                        model_name TEXT NOT NULL,
                        updated_by TEXT,
                        created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL,
                        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL
                    )
                    """))
        maker = async_sessionmaker(engine, expire_on_commit=False)
        yield _SqliteDatabase(maker)
    finally:
        await engine.dispose()


async def test_load_profile_uses_targeted_lookup_and_single_decrypt() -> None:
    """验证定向查库仅解密选中供应商，且遵循专用优先、停用不回退及缺失回退规则。"""
    cipher = _CountingCipher("p" * 32)
    async with _llm_sqlite_db() as db:
        assert await service.load_profile(cast(Database, db), None) is None
        assert db.session_opens == 0

        assert (
            await service.load_profile(
                cast(Database, db), cast(SecretCipher, cipher)
            )
            is None
        )
        assert cipher.decrypt_calls == 0

        kb_id = uuid.uuid4()
        plat_id = uuid.uuid4()
        unrelated_id = uuid.uuid4()
        async with db.session() as session:
            session.add_all(
                [
                    LlmProvider(
                        id=unrelated_id,
                        name="unused-chat",
                        kind="openai_compat",
                        base_url="https://chat.test/v1",
                        api_key_enc=cipher.encrypt("sk-chat"),
                        is_enabled=True,
                        models_json=[{"name": "chat-1", "kind": "chat"}],
                    ),
                    LlmProvider(
                        id=kb_id,
                        name="知识库供应商",
                        kind="openai_compat",
                        base_url="https://kb.test/v1",
                        api_key_enc=cipher.encrypt("sk-kb"),
                        is_enabled=True,
                        models_json=[
                            {
                                "name": "embed-kb",
                                "kind": "embedding",
                                "dimensions": 1024,
                            }
                        ],
                    ),
                    LlmProvider(
                        id=plat_id,
                        name="智能搜索供应商",
                        kind="openai_compat",
                        base_url="https://search.test/v1",
                        api_key_enc=cipher.encrypt("sk-search"),
                        is_enabled=True,
                        options_json={"mrl_source_dimensions": 2048},
                        models_json=[
                            {
                                "name": "embed-search",
                                "kind": "embedding",
                                "dimensions": 512,
                            }
                        ],
                    ),
                    LlmAssignment(
                        purpose="knowledge.embedding",
                        provider_id=kb_id,
                        model_name="embed-kb",
                    ),
                ]
            )

        fallback = await service.load_profile(
            cast(Database, db), cast(SecretCipher, cipher)
        )
        assert fallback is not None
        assert fallback.purpose == "knowledge.embedding"
        assert fallback.is_fallback is True
        assert cipher.decrypt_calls == 1

        async with db.session() as session:
            session.add(
                LlmAssignment(
                    purpose="platform.embedding",
                    provider_id=plat_id,
                    model_name="embed-search",
                )
            )
        cipher.decrypt_calls = 0
        dedicated = await service.load_profile(
            cast(Database, db), cast(SecretCipher, cipher)
        )
        assert dedicated is not None
        assert dedicated.purpose == "platform.embedding"
        assert dedicated.is_fallback is False
        assert dedicated.endpoint.source_dimensions == 2048
        assert cipher.decrypt_calls == 1

        async with db.session() as session:
            row = await session.get(LlmProvider, plat_id)
            assert row is not None
            row.is_enabled = False
        cipher.decrypt_calls = 0
        assert (
            await service.load_profile(
                cast(Database, db), cast(SecretCipher, cipher)
            )
            is None
        )
        assert cipher.decrypt_calls == 0

        async with db.session() as session:
            row = await session.get(LlmProvider, plat_id)
            assert row is not None
            row.is_enabled = True
            row.api_key_enc = "corrupt-cipher"
        assert (
            await service.load_profile(
                cast(Database, db), cast(SecretCipher, cipher)
            )
            is None
        )

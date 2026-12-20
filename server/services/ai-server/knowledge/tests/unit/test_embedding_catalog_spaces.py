"""验证同名同端点不同供应商的向量空间隔离与停用拦截契约。"""

from dataclasses import replace

import httpx2 as httpx
import pytest
from openai import DefaultAsyncHttpxClient
from pydantic import SecretStr

from knowledge_server.apps.knowledge.services.embedding import (
    EmbeddingUnavailable,
)
from knowledge_server.apps.knowledge.services.embedding.catalog import (
    CatalogEmbedder,
    CatalogTransport,
    close_embedding,
)
from knowledge_server.llm_purposes import PURPOSE_EMBEDDING
from llmcore.catalog import Assignment, ModelCatalog, ModelSpec, ProviderSpec


def configured(active: str, *, is_old_enabled: bool) -> ModelCatalog:
    """构造包含新旧供应商配置的模型目录。

    Args: active, is_old_enabled。
    """
    model = ModelSpec("equal", "embedding", dimensions=4)

    def provider(name: str, is_enabled: bool) -> ProviderSpec:
        """构造指定名称与启用状态的供应商描述。

        Args: name, is_enabled。
        """
        return ProviderSpec(
            name,
            name,
            "openai_compat",
            "http://model.test/v1",
            SecretStr(name),
            is_enabled,
            (model,),
        )

    return ModelCatalog(
        (provider("old", is_old_enabled), provider("new", True)),
        (Assignment(PURPOSE_EMBEDDING, active, "equal"),),
    )


class Directory:
    """提供可替换模型目录快照的测试替身。"""

    def __init__(self) -> None:
        """初始化为启用旧供应商的模型目录。"""
        self.value = configured("old", is_old_enabled=True)

    def snapshot(self) -> ModelCatalog:
        """返回当前模型目录快照。"""
        return self.value

    async def refresh(self, *, is_forced: bool = False) -> ModelCatalog:
        """返回当前模型目录快照以模拟刷新。

        Args: is_forced。
        """
        del is_forced
        return self.value


async def test_registered_old_model_remains_queryable_until_disabled() -> None:
    """验证已绑定旧模型在停用前仍可调用、停用后被拒绝。"""
    directory = Directory()

    async def reply(request: httpx.Request) -> httpx.Response:
        """按鉴权头返回可区分的模拟向量响应。

        Args: request。
        """
        values = (
            [1.0, 0.0, 0.0, 0.0]
            if request.headers["authorization"] == "Bearer old"
            else [0.0, 1.0, 0.0, 0.0]
        )
        return httpx.Response(
            200,
            json={
                "object": "list",
                "model": "equal",
                "data": [
                    {"object": "embedding", "index": 0, "embedding": values}
                ],
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            },
        )

    transport = CatalogTransport(
        directory,
        lambda: None,
        1.0,
        DefaultAsyncHttpxClient(transport=httpx.MockTransport(reply)),
    )
    editor = CatalogEmbedder(transport, 128)
    try:
        old = editor.space
        assert old is not None
        directory.value = configured("new", is_old_enabled=True)
        target = editor.space
        assert target is not None
        assert target.identity != old.identity
        bound = editor.for_space(old.identity)
        assert bound is not None
        outcome = await bound.embed_batch(["sample"])
        assert outcome.identity == old.identity
        assert outcome.vectors == [[1.0, 0.0, 0.0, 0.0]]
        directory.value = configured("new", is_old_enabled=False)
        assert editor.for_space(old.identity) is None
        with pytest.raises(EmbeddingUnavailable):
            await bound.embed_batch(["sample"])
    finally:
        await close_embedding(editor)


async def test_projection_changes_the_space_and_verifies_source_width() -> None:
    """验证投影配置变更会切换空间标识并校验源维度后归一化输出。"""
    directory = Directory()
    transport = CatalogTransport(
        directory,
        lambda: None,
        1,
        DefaultAsyncHttpxClient(
            transport=httpx.MockTransport(
                lambda _: httpx.Response(
                    200,
                    json={
                        "object": "list",
                        "model": "equal",
                        "data": [
                            {
                                "object": "embedding",
                                "index": 0,
                                "embedding": [3.0, 4.0, 0.0, 0.0, 3.0, 1.0],
                            }
                        ],
                        "usage": {"prompt_tokens": 1, "total_tokens": 1},
                    },
                )
            )
        ),
    )
    editor = CatalogEmbedder(transport, 128)
    try:
        old = editor.space
        assert old is not None
        changed = replace(
            directory.value.providers[0], options={"mrl_source_dimensions": 6}
        )
        directory.value = replace(directory.value, providers=(changed,))
        current = editor.space
        assert current is not None
        assert current.identity != old.identity
        assert editor.for_space(old.identity) is None
        batch = await editor.embed_batch(["压力"])
        assert batch.identity == current.identity
        assert batch.vectors == [[0.6, 0.8, 0.0, 0.0]]
    finally:
        await close_embedding(editor)

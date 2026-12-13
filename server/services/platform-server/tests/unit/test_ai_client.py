"""点位批次跨进程回执与目录转交只信任本次请求。"""

import json

import httpx
import pytest
from pydantic import SecretStr

from lib.errors import DependencyUnavailable
from llmcore.embedding_wire import EmbeddingRequest
from platform_server.ai_client import AiClient

SPACE = "a" * 64
BATCH = EmbeddingRequest(signature=SPACE, texts=["温度", "压力"])


async def test_ordered_embeddings_only_send_service_identity() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert request.headers["x-service-key"] == "local"
        assert "traceparent" in request.headers
        assert "authorization" not in request.headers
        data = {"signature": SPACE}
        if request.method == "POST":
            assert json.loads(request.content) == BATCH.model_dump()
            data["vectors"] = [[1.0, 0.0], [0.0, 1.0]]
        return httpx.Response(200, json={"code": 0, "data": data})

    client = AiClient(
        "http://test",
        SecretStr("local"),
        transport=httpx.MockTransport(respond),
    )
    try:
        space = await client.space()
        assert space is not None
        assert space.signature == SPACE
        assert await client.embed(BATCH) == [[1.0, 0.0], [0.0, 1.0]]
    finally:
        await client.close()


@pytest.mark.parametrize(
    "data",
    [
        None,
        {"signature": "b" * 64, "vectors": [[1.0], [1.0]]},
        {"signature": SPACE, "vectors": [[1.0]]},
        {"signature": SPACE, "vectors": [[1.0], [1.0, 0.0]]},
    ],
)
async def test_stale_or_partial_batch_is_never_accepted(data: object) -> None:
    client = AiClient(
        "http://test",
        SecretStr("local"),
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json={"code": 0, "data": data})
        ),
    )
    try:
        with pytest.raises(DependencyUnavailable):
            await client.embed(BATCH)
    finally:
        await client.close()

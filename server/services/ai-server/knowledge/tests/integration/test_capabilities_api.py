"""验证能力查询接口在未配置模型时的响应契约与鉴权要求。"""

import httpx

from knowledge_server.app import build_app
from knowledge_server.settings import API_PREFIX

PATH = f"{API_PREFIX}/capabilities"  # 能力查询接口路径


async def test_capabilities_answers_without_any_model(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未配置任何模型时仍正常返回禁用状态及重排原因。Args: app_client。"""
    response = await app_client.get(PATH)
    assert response.status_code == httpx.codes.OK
    body = response.json()
    assert body["code"] == 0
    assert body["data"]["is_embedding_enabled"] is False
    assert body["data"]["is_model_enabled"] is False
    assert body["data"]["rerank"]["is_enabled"] is False
    assert body["data"]["rerank"]["reason"]


async def test_capabilities_names_the_two_lanes(
    app_client: httpx.AsyncClient,
) -> None:
    """验证能力响应始终标明双路检索名称。Args: app_client。"""
    response = await app_client.get(PATH)
    index = response.json()["data"]["index"]
    assert index["vector"] == "pgvector"
    assert index["keyword"] == "trgm"
    assert index["reason"] == ""


async def test_anonymous_is_rejected(settings: object) -> None:
    """验证匿名请求访问能力接口会被拒绝。Args: settings。"""
    transport = httpx.ASGITransport(
        app=build_app(settings)  # pyright: ignore[reportArgumentType]
    )
    async with httpx.AsyncClient(
        transport=transport, base_url="http://knowledge-test"
    ) as client:
        response = await client.get(PATH)
    assert response.status_code == httpx.codes.UNAUTHORIZED

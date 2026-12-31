"""统一服务从管理入口分配模型，经内部接口核对空间与授权。"""

from dataclasses import replace
from types import SimpleNamespace

from ai_assistant.settings import Settings
from integration import test_llm_providers_api as api
from integration.catalog_support import AppContext

llm_context = api.llm_context
PATH = "/internal/v1/ai/point-embeddings"  # 内部点位嵌入接口路径


async def test_catalog_rotation_invalidates_inflight_point_batches(
    llm_context: AppContext, settings: Settings
) -> None:
    """验证模型目录变更会使在途点位嵌入批次签名失效。

    Args: llm_context, settings。
    """
    client = llm_context.client
    app = llm_context.app
    app.state.catalog_container = replace(
        app.state.catalog_container,
        database=SimpleNamespace(session=llm_context.sessions.begin),
    )
    headers = {"X-Service-Key": settings.edge_service_key.get_secret_value()}
    assert (await client.get(PATH, headers=headers)).json()["data"] is None
    provider = await api._create(client)
    assigned = await client.put(
        f"{api.PURPOSES}/knowledge.embedding",
        json={"provider_id": provider["id"], "model_name": "text-embedding-v3"},
    )
    assert assigned.status_code == 200
    before = api.data_of(await client.get(PATH, headers=headers))
    assert set(before) == {
        "signature",
        "purpose",
        "provider_name",
        "model_name",
        "dimensions",
        "is_fallback",
    }
    assert before["purpose"] == "knowledge.embedding"
    assert before["provider_name"] == "百炼"
    assert before["model_name"] == "text-embedding-v3"
    assert before["dimensions"] == 1024
    assert before["is_fallback"] is True
    changed = await client.patch(
        f"{api.PROVIDERS}/{provider['id']}",
        json={"options": {"mrl_source_dimensions": 4096}},
    )
    assert changed.status_code == 200
    after = api.data_of(await client.get(PATH, headers=headers))
    assert after["signature"] != before["signature"]
    response = await client.post(
        f"{PATH}:embed",
        json={"signature": before["signature"], "texts": ["送风温度"]},
        headers=headers,
    )
    assert response.status_code == 409
    dedicated = await client.put(
        f"{api.PURPOSES}/platform.embedding",
        json={"provider_id": provider["id"], "model_name": "text-embedding-v3"},
    )
    assert dedicated.status_code == 200
    explicit = api.data_of(await client.get(PATH, headers=headers))
    assert explicit["purpose"] == "platform.embedding"
    assert explicit["is_fallback"] is False


async def test_provider_is_visible_through_the_local_catalog(
    llm_context: AppContext,
) -> None:
    """验证分配后的模型供应商可通过本地目录解析。

    Args: llm_context。
    """
    client = llm_context.client
    provider = await api._create(client)
    assigned = await client.put(
        f"{api.PURPOSES}/assistant.chat",
        json={"provider_id": provider["id"], "model_name": "qwen-plus"},
    )
    assert assigned.status_code == 200
    assistant = llm_context.app.state.assistant_container
    catalog = await assistant.catalog.confirm_current()
    model = catalog.resolve("assistant.chat")
    assert model is not None
    assert model.provider.id == provider["id"]
    assert model.model.name == "qwen-plus"

"""统一服务从管理入口分配模型，经内部接口核对空间与授权。"""

from dataclasses import replace
from types import SimpleNamespace

from ai_assistant.settings import Settings
from integration import test_llm_providers_api as api
from integration.catalog_support import AppContext

llm_context = api.llm_context
PATH = "/internal/v1/ai/point-embeddings"


async def test_catalog_rotation_invalidates_inflight_point_batches(
    llm_context: AppContext, settings: Settings
) -> None:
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
    assert set(before) == {"signature"}
    changed = await client.patch(
        f"{api.PROVIDERS}/{provider['id']}",
        json={"options": {"mrl_source_dimensions": 4096}},
    )
    assert changed.status_code == 200
    after = api.data_of(await client.get(PATH, headers=headers))
    assert after["signature"] != before["signature"]
    response = await client.post(
        f"{PATH}:embed", json={**before, "texts": ["送风温度"]}, headers=headers
    )
    assert response.status_code == 409


async def test_provider_is_visible_through_the_local_catalog(
    llm_context: AppContext,
) -> None:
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

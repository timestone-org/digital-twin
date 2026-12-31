"""验证工作流助手与平台嵌入独立模型用途的契约。"""

import httpx
import pytest

from integration import test_llm_providers_api as api
from integration.catalog_support import AppContext

pytestmark = pytest.mark.requires_postgres
llm_context = api.llm_context


async def test_workflow_assignment_is_independent_of_chat(
    llm_context: AppContext,
) -> None:
    """验证工作流用途分配独立于对话用途。Args: llm_context。"""
    client = llm_context.client
    listed = api.data_of(await client.get(api.PURPOSES))
    workflow = next(
        one for one in listed if one["purpose"] == "assistant.workflow"
    )
    assert workflow["provider_id"] is None
    assert workflow["has_env_default"] is False

    created = await api._create(client)
    url = f"{api.PURPOSES}/assistant.workflow"
    assigned = await client.put(
        url, json={"provider_id": created["id"], "model_name": "qwen-plus"}
    )
    assert assigned.status_code == httpx.codes.OK
    assert api.data_of(assigned)["model_name"] == "qwen-plus"
    by_purpose = {
        one["purpose"]: one
        for one in api.data_of(await client.get(api.PURPOSES))
    }
    assert by_purpose["assistant.chat"]["provider_id"] is None
    assert by_purpose["assistant.workflow"]["provider_id"] == created["id"]

    cleared = await client.delete(url)
    assert cleared.status_code == httpx.codes.NO_CONTENT
    workflow = api.data_of(await client.get(api.PURPOSES))
    assert (
        next(one for one in workflow if one["purpose"] == "assistant.workflow")[
            "model_name"
        ]
        is None
    )


async def test_workflow_rejects_embedding_models(
    llm_context: AppContext,
) -> None:
    """验证工作流用途拒绝分配嵌入模型。Args: llm_context。"""
    client = llm_context.client
    provider = await api._create(client)
    response = await client.put(
        f"{api.PURPOSES}/assistant.workflow",
        json={"provider_id": provider["id"], "model_name": "text-embedding-v3"},
    )
    assert response.status_code == httpx.codes.BAD_REQUEST


async def test_platform_embedding_assignment_is_independent_and_rejects_chat(
    llm_context: AppContext,
) -> None:
    """验证平台嵌入用途独立且拒绝对话模型。Args: llm_context。"""
    client = llm_context.client
    listed = api.data_of(await client.get(api.PURPOSES))
    target = next(
        one for one in listed if one["purpose"] == "platform.embedding"
    )
    assert target["consumer"] == "platform"
    assert target["kind"] == "embedding"
    assert target["provider_id"] is None
    assert target["has_env_default"] is False

    provider = await api._create(client)
    url = f"{api.PURPOSES}/platform.embedding"
    rejected = await client.put(
        url, json={"provider_id": provider["id"], "model_name": "qwen-plus"}
    )
    assert rejected.status_code == httpx.codes.BAD_REQUEST

    assigned = await client.put(
        url,
        json={"provider_id": provider["id"], "model_name": "text-embedding-v3"},
    )
    assert assigned.status_code == httpx.codes.OK
    assert api.data_of(assigned)["model_name"] == "text-embedding-v3"

    cleared = await client.delete(url)
    assert cleared.status_code == httpx.codes.NO_CONTENT

"""验证 FunASR 供应商配置与语音识别用途分配的契约。"""

import httpx
import pytest

from ai_assistant.settings import Settings
from integration import test_llm_providers_api as api
from integration.catalog_support import AppContext

pytestmark = pytest.mark.requires_postgres
llm_context = api.llm_context


@pytest.mark.parametrize("api_key", [None, "test-asr-credential"])
async def test_funasr_assignment_delivers_full_ws_path_and_optional_key(
    llm_context: AppContext, settings: Settings, api_key: str | None
) -> None:
    """验证 FunASR 分配下发完整 WS 路径与可选密钥。

    Args: llm_context, settings, api_key。
    """
    client = llm_context.client
    provider = await api._create(
        client,
        kind="funasr",
        name="语音识别",
        api_key=api_key,
        base_url="ws://speech.internal/recognize/",
        models=[{"kind": "asr", "name": "2pass"}],
    )
    assert "api_key" not in provider
    assert provider["base_url"] == "ws://speech.internal/recognize/"
    provider_path = f"{api.PROVIDERS}/{provider['id']}"
    rejected = await client.patch(
        provider_path, json={"base_url": "https://speech.internal"}
    )
    assert rejected.status_code == httpx.codes.BAD_REQUEST
    updated = await client.patch(
        provider_path, json={"base_url": "wss://speech.internal/new/"}
    )
    assert updated.status_code == httpx.codes.OK
    assigned = await client.put(
        f"{api.PURPOSES}/knowledge.asr",
        json={"provider_id": provider["id"], "model_name": "2pass"},
    )
    assert assigned.status_code == httpx.codes.OK
    catalog = api.data_of(
        await client.get(
            api.CATALOG,
            headers={
                "X-Service-Key": settings.edge_service_key.get_secret_value()
            },
        )
    )
    [assignment] = catalog["assignments"]
    assert assignment["purpose"] == "knowledge.asr"
    assert assignment["model_name"] == "2pass"
    [configured] = catalog["providers"]
    assert configured["base_url"] == "wss://speech.internal/new/"
    assert configured["api_key"] == (api_key or "")

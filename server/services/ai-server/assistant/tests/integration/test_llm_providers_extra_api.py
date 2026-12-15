"""模型供应商更新冲突、探测端点与空用途幂等清理的集成契约。"""

from dataclasses import replace
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from ai_server.apps.llm_providers.api import llm_providers as api_mod
from ai_server.apps.llm_providers.services.probe import ProbeResult
from integration.catalog_support import AppContext
from lib.crypto import SecretCipher

pytestmark = pytest.mark.requires_postgres

PROVIDERS = "/api/v1/platform/llm-providers"
PURPOSES = "/api/v1/platform/llm-purposes"
SECRET = "llm-provider-secret-0123456789abcdef"


def _data(response: httpx.Response) -> Any:
    return response.json()["data"]


def _body(name: str = "百炼") -> dict[str, object]:
    return {
        "name": name,
        "base_url": "https://endpoint/compatible-mode/v1/",
        "api_key": "sk-very-secret-1234",
        "models": [{"name": "qwen-plus", "kind": "chat", "has_vision": True}],
    }


@pytest.fixture
def llm_context(app_context: AppContext) -> AppContext:
    application = app_context.app
    container = application.state.catalog_container
    application.state.catalog_container = replace(
        container,
        llm=replace(container.llm, cipher=SecretCipher(SECRET, label="test")),
        settings=container.settings.model_copy(
            update={"llm_provider_secret": SecretStr(SECRET)}
        ),
    )
    return app_context


async def _create(client: httpx.AsyncClient, name: str = "百炼") -> Any:
    response = await client.post(PROVIDERS, json=_body(name))
    assert response.status_code == 201, response.text
    return _data(response)


async def test_updating_key_flags_notes_and_duplicate_name_conflict(
    llm_context: AppContext,
) -> None:
    first = await _create(llm_context.client, name="一路")
    second = await _create(llm_context.client, name="二路")
    updated = await llm_context.client.patch(
        f"{PROVIDERS}/{first['id']}",
        json={
            "api_key": "sk-rotated-9876",
            "is_enabled": False,
            "notes": "备用线路",
        },
    )
    assert updated.status_code == httpx.codes.OK
    body = _data(updated)
    assert body["api_key_hint"] == "…9876"
    assert body["is_enabled"] is False
    assert body["notes"] == "备用线路"

    conflict = await llm_context.client.patch(
        f"{PROVIDERS}/{second['id']}", json={"name": "一路"}
    )
    assert conflict.status_code == 409


async def test_clearing_unassigned_purpose_and_unknown_provider_assignment(
    llm_context: AppContext,
) -> None:
    idempotent = await llm_context.client.delete(f"{PURPOSES}/assistant.chat")
    assert idempotent.status_code == 204
    missing = await llm_context.client.put(
        f"{PURPOSES}/assistant.chat",
        json={
            "provider_id": "00000000-0000-0000-0000-000000000099",
            "model_name": "qwen-plus",
        },
    )
    assert missing.status_code == 404


async def test_probe_draft_and_stored_provider_endpoints(
    llm_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fake_probe(**_kwargs: object) -> ProbeResult:
        return ProbeResult(is_ok=True, message="端点可用", model_names=["m1"])

    monkeypatch.setattr(api_mod, "probe_endpoint", fake_probe)
    draft = await llm_context.client.post(
        f"{PROVIDERS}:probe",
        json={
            "kind": "openai_compat",
            "base_url": "https://endpoint/v1",
            "api_key": "sk-draft-1234",
        },
    )
    assert draft.status_code == httpx.codes.OK
    assert _data(draft)["is_ok"] is True

    created = await _create(llm_context.client)
    stored = await llm_context.client.post(f"{PROVIDERS}/{created['id']}:probe")
    assert stored.status_code == httpx.codes.OK
    assert _data(stored)["model_names"] == ["m1"]

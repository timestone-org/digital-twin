"""验证模型供应商管理、密钥加密存储、用途分配与内部目录接口契约。"""

from dataclasses import replace
from typing import Any

import httpx
import pytest
from conftest import HeaderFactory as SignHeaders
from pydantic import SecretStr
from sqlalchemy import select

from ai_server.apps.llm_providers.catalog import LLM_VIEW
from ai_server.apps.llm_providers.models import LlmProvider
from integration.catalog_support import AppContext
from lib.crypto import SecretCipher

pytestmark = pytest.mark.requires_postgres

PROVIDERS = "/api/v1/platform/llm-providers"  # 供应商管理接口前缀
KINDS = "/api/v1/platform/llm-provider-kinds"  # 供应商类型目录接口前缀
PURPOSES = "/api/v1/platform/llm-purposes"  # 模型用途接口前缀
CATALOG = "/internal/v1/platform/llm-catalog"  # 内部模型目录接口路径
SECRET = "llm-provider-secret-0123456789abcdef"  # 测试用加密主密钥
HTTP_CREATED = 201  # 创建成功状态码
HTTP_NO_CONTENT = 204  # 无内容状态码
HTTP_BAD_REQUEST = 400  # 错误请求状态码
HTTP_UNAUTHORIZED = 401  # 未认证状态码
HTTP_FORBIDDEN = 403  # 无权限状态码
HTTP_NOT_FOUND = 404  # 未找到状态码
HTTP_CONFLICT = 409  # 资源冲突状态码
HTTP_UNAVAILABLE = 503  # 服务不可用状态码


def data_of(response: httpx.Response) -> Any:
    """提取响应信封中的 data 字段。Args: response。"""
    return response.json()["data"]


def _body(name: str = "百炼", **overrides: object) -> dict[str, object]:
    """构造供应商创建请求体样本。Args: name, overrides。"""
    base: dict[str, object] = {
        "name": name,
        "base_url": "https://endpoint/compatible-mode/v1/",
        "api_key": "sk-very-secret-1234",
        "models": [
            {"name": "qwen-plus", "kind": "chat", "has_vision": True},
            {
                "name": "text-embedding-v3",
                "kind": "embedding",
                "dimensions": 1024,
            },
        ],
    }
    base.update(overrides)
    return base


@pytest.fixture
def llm_context(app_context: AppContext) -> AppContext:
    """为测试容器注入加密器与测试密钥配置。Args: app_context。"""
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


async def _create(client: httpx.AsyncClient, **overrides: object) -> Any:
    """调用接口创建测试供应商并返回响应数据。Args: client, overrides。"""
    response = await client.post(PROVIDERS, json=_body(**overrides))
    assert response.status_code == HTTP_CREATED, response.text
    return data_of(response)


async def test_the_key_is_stored_encrypted_and_never_returned(
    llm_context: AppContext,
) -> None:
    """验证 API 密钥密文落库且对外响应不返回明文。Args: llm_context。"""
    created = await _create(llm_context.client)
    assert created["api_key_hint"] == "…1234"
    assert "api_key" not in created
    assert created["base_url"] == "https://endpoint/compatible-mode/v1"
    row = (await llm_context.session.execute(select(LlmProvider))).scalar_one()
    assert "sk-very-secret" not in row.api_key_enc
    listed = data_of(await llm_context.client.get(PROVIDERS))
    assert listed["total"] == 1
    assert "api_key" not in listed["items"][0]


async def test_creating_twice_with_the_same_name_conflicts(
    llm_context: AppContext,
) -> None:
    """验证同名创建供应商返回 409 冲突。Args: llm_context。"""
    await _create(llm_context.client)
    response = await llm_context.client.post(PROVIDERS, json=_body())
    assert response.status_code == HTTP_CONFLICT


async def test_the_idempotency_key_makes_the_create_replayable(
    llm_context: AppContext,
) -> None:
    """验证相同幂等键重复创建返回同一供应商。Args: llm_context。"""
    headers = {"Idempotency-Key": "k-1"}
    first = await llm_context.client.post(
        PROVIDERS, json=_body(), headers=headers
    )
    again = await llm_context.client.post(
        PROVIDERS, json=_body(), headers=headers
    )
    assert first.status_code == HTTP_CREATED
    assert again.status_code == HTTP_CREATED
    assert data_of(first)["id"] == data_of(again)["id"]


async def test_updating_without_a_key_keeps_the_old_one(
    llm_context: AppContext,
) -> None:
    """验证更新时省略密钥会保留原有密钥。Args: llm_context。"""
    created = await _create(llm_context.client)
    response = await llm_context.client.patch(
        f"{PROVIDERS}/{created['id']}",
        json={"name": "改名", "extra_body": None},
    )
    assert response.status_code == httpx.codes.OK
    assert data_of(response)["name"] == "改名"
    assert data_of(response)["api_key_hint"] == "…1234"


async def test_assigning_a_purpose_then_the_provider_cannot_be_deleted(
    llm_context: AppContext,
) -> None:
    """验证被用途引用的供应商禁止删除。Args: llm_context。"""
    created = await _create(llm_context.client)
    assigned = await llm_context.client.put(
        f"{PURPOSES}/assistant.chat",
        json={"provider_id": created["id"], "model_name": "qwen-plus"},
    )
    assert assigned.status_code == httpx.codes.OK, assigned.text
    assert data_of(assigned)["provider_name"] == "百炼"
    detail = data_of(
        await llm_context.client.get(f"{PROVIDERS}/{created['id']}")
    )
    assert detail["assigned_purposes"] == ["assistant.chat"]

    blocked = await llm_context.client.delete(f"{PROVIDERS}/{created['id']}")
    assert blocked.status_code == HTTP_CONFLICT

    cleared = await llm_context.client.delete(f"{PURPOSES}/assistant.chat")
    assert cleared.status_code == HTTP_NO_CONTENT
    gone = await llm_context.client.delete(f"{PROVIDERS}/{created['id']}")
    assert gone.status_code == HTTP_NO_CONTENT


async def test_dropping_an_assigned_model_is_refused(
    llm_context: AppContext,
) -> None:
    """验证更新时移除已被分配的模型返回 409。Args: llm_context。"""
    created = await _create(llm_context.client)
    url = f"{PROVIDERS}/{created['id']}"
    await llm_context.client.put(
        f"{PURPOSES}/assistant.chat",
        json={"provider_id": created["id"], "model_name": "qwen-plus"},
    )
    response = await llm_context.client.patch(
        url,
        json={"models": [{"name": "qwen-max", "kind": "chat"}]},
    )
    assert response.status_code == HTTP_CONFLICT, response.text
    assert "qwen-plus" in response.json()["message"]
    kept = data_of(await llm_context.client.get(url))
    assert [one["name"] for one in kept["models"]] == [
        "qwen-plus",
        "text-embedding-v3",
    ]


async def test_an_assigned_vision_model_cannot_lose_vision(
    llm_context: AppContext,
) -> None:
    """验证已分配视觉用途的模型禁止关闭视觉能力。Args: llm_context。"""
    created = await _create(llm_context.client)
    await llm_context.client.put(
        f"{PURPOSES}/assistant.vision",
        json={"provider_id": created["id"], "model_name": "qwen-plus"},
    )
    response = await llm_context.client.patch(
        f"{PROVIDERS}/{created['id']}",
        json={
            "models": [
                {"name": "qwen-plus", "kind": "chat", "has_vision": False}
            ]
        },
    )
    assert response.status_code == HTTP_CONFLICT


async def test_editing_models_that_keeps_assignments_valid_is_fine(
    llm_context: AppContext,
) -> None:
    """验证保留已分配模型的更新请求可正常生效。Args: llm_context。"""
    created = await _create(llm_context.client)
    await llm_context.client.put(
        f"{PURPOSES}/assistant.chat",
        json={"provider_id": created["id"], "model_name": "qwen-plus"},
    )
    response = await llm_context.client.patch(
        f"{PROVIDERS}/{created['id']}",
        json={"models": [{"name": "qwen-plus", "kind": "chat"}]},
    )
    assert response.status_code == httpx.codes.OK, response.text


async def test_an_already_orphaned_assignment_does_not_lock_the_form(
    llm_context: AppContext,
) -> None:
    """验证既有孤立分配不阻塞供应商信息更新。Args: llm_context。"""
    created = await _create(llm_context.client)
    await llm_context.client.put(
        f"{PURPOSES}/assistant.chat",
        json={"provider_id": created["id"], "model_name": "qwen-plus"},
    )
    row = (await llm_context.session.execute(select(LlmProvider))).scalar_one()
    row.models_json = [{"name": "qwen-max", "kind": "chat"}]
    await llm_context.session.flush()
    response = await llm_context.client.patch(
        f"{PROVIDERS}/{created['id']}",
        json={
            "name": "百炼二号",
            "models": [{"name": "qwen-max", "kind": "chat"}],
        },
    )
    assert response.status_code == httpx.codes.OK, response.text


@pytest.mark.parametrize(
    ("purpose", "model", "expected"),
    [
        ("assistant.embedding", "qwen-plus", HTTP_BAD_REQUEST),
        ("assistant.chat", "text-embedding-v3", HTTP_BAD_REQUEST),
        ("assistant.chat", "no-such-model", HTTP_BAD_REQUEST),
        ("assistant.nonsense", "qwen-plus", HTTP_NOT_FOUND),
    ],
    ids=[
        "chat-for-embedding",
        "embedding-for-chat",
        "unknown-model",
        "unknown",
    ],
)
async def test_a_mismatched_assignment_is_rejected(
    llm_context: AppContext, purpose: str, model: str, expected: int
) -> None:
    """验证用途与模型不匹配或未知时被拒绝。

    Args: llm_context, purpose, model, expected。
    """
    created = await _create(llm_context.client)
    response = await llm_context.client.put(
        f"{PURPOSES}/{purpose}",
        json={"provider_id": created["id"], "model_name": model},
    )
    assert response.status_code == expected


async def test_a_vision_purpose_needs_a_vision_model(
    llm_context: AppContext,
) -> None:
    """验证视觉用途拒绝非视觉模型。Args: llm_context。"""
    created = await _create(
        llm_context.client,
        models=[{"name": "blind", "kind": "chat", "has_vision": False}],
    )
    response = await llm_context.client.put(
        f"{PURPOSES}/assistant.vision",
        json={"provider_id": created["id"], "model_name": "blind"},
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_the_purpose_list_covers_every_purpose_once(
    llm_context: AppContext,
) -> None:
    """验证用途列表不重复且初始未分配供应商。Args: llm_context。"""
    listed = data_of(await llm_context.client.get(PURPOSES))
    codes = [one["purpose"] for one in listed]
    assert len(codes) == len(set(codes))
    assert "assistant.chat" in codes
    assert "knowledge.embedding" in codes
    assert all(one["provider_id"] is None for one in listed)


async def test_a_rerank_purpose_reaches_the_catalog_with_its_dialect(
    llm_context: AppContext, settings: Any
) -> None:
    """验证重排用途连同供应商方言下发至内部目录。

    Args: llm_context, settings。
    """
    created = await _create(
        llm_context.client,
        name="重排那一路",
        models=[{"name": "gte-rerank-v2", "kind": "rerank"}],
        options={"rerank_dialect": "dashscope"},
    )
    assigned = await llm_context.client.put(
        f"{PURPOSES}/knowledge.rerank",
        json={"provider_id": created["id"], "model_name": "gte-rerank-v2"},
    )
    assert assigned.status_code == httpx.codes.OK
    service_key = settings.edge_service_key.get_secret_value()
    catalog = data_of(
        await llm_context.client.get(
            CATALOG, headers={"X-Service-Key": service_key}
        )
    )
    provider = catalog["providers"][0]
    assert provider["options"] == {"rerank_dialect": "dashscope"}
    assert provider["models"][0]["kind"] == "rerank"
    assert provider["models"][0]["dimensions"] is None
    assert catalog["assignments"][0]["purpose"] == "knowledge.rerank"


async def test_a_rerank_purpose_refuses_a_chat_model(
    llm_context: AppContext,
) -> None:
    """验证重排用途拒绝对话模型。Args: llm_context。"""
    created = await _create(llm_context.client)
    response = await llm_context.client.put(
        f"{PURPOSES}/knowledge.rerank",
        json={"provider_id": created["id"], "model_name": "qwen-plus"},
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_the_internal_catalog_carries_the_plain_key(
    llm_context: AppContext, settings: Any
) -> None:
    """验证内部目录接口携带明文密钥与用途分配。

    Args: llm_context, settings。
    """
    created = await _create(llm_context.client)
    await llm_context.client.put(
        f"{PURPOSES}/knowledge.embedding",
        json={"provider_id": created["id"], "model_name": "text-embedding-v3"},
    )
    service_key = settings.edge_service_key.get_secret_value()
    response = await llm_context.client.get(
        CATALOG, headers={"X-Service-Key": service_key}
    )
    assert response.status_code == httpx.codes.OK
    catalog = data_of(response)
    assert catalog["version"]
    assert catalog["providers"][0]["api_key"] == "sk-very-secret-1234"
    assert catalog["assignments"] == [
        {
            "purpose": "knowledge.embedding",
            "provider_id": created["id"],
            "model_name": "text-embedding-v3",
        }
    ]


async def test_the_internal_catalog_refuses_without_the_service_key(
    llm_context: AppContext,
) -> None:
    """验证缺少服务密钥时内部目录接口返回 401。Args: llm_context。"""
    response = await llm_context.client.get(CATALOG)
    assert response.status_code == HTTP_UNAUTHORIZED


async def test_a_viewer_can_list_but_not_write(
    llm_context: AppContext, sign: SignHeaders
) -> None:
    """验证只读权限可查询列表但禁止写入。Args: llm_context, sign。"""
    viewer = sign((LLM_VIEW,))
    listed = await llm_context.client.get(PROVIDERS, headers=viewer)
    assert listed.status_code == httpx.codes.OK
    denied = await llm_context.client.post(
        PROVIDERS, json=_body(), headers=viewer
    )
    assert denied.status_code == HTTP_FORBIDDEN


async def test_without_the_secret_the_face_is_absent_not_broken(
    app_context: AppContext, settings: Any
) -> None:
    """验证未配置加密密钥时写接口返回 503 且内部目录为空。

    Args: app_context, settings。
    """
    response = await app_context.client.post(PROVIDERS, json=_body())
    assert response.status_code == HTTP_UNAVAILABLE
    listed = await app_context.client.get(PROVIDERS)
    assert listed.status_code == httpx.codes.OK
    catalog = await app_context.client.get(
        CATALOG,
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert catalog.status_code == httpx.codes.OK
    assert data_of(catalog)["providers"] == []


def _codex_body(**overrides: object) -> dict[str, object]:
    """构造订阅登录形态供应商请求体样本。Args: overrides。"""
    base: dict[str, object] = {
        "name": "Codex",
        "kind": "codex_oauth",
        "models": [{"name": "gpt-5-codex", "kind": "chat"}],
        "options": {"default_effort": "high"},
    }
    base.update(overrides)
    return base


async def test_a_login_based_provider_is_created_without_an_endpoint(
    llm_context: AppContext,
) -> None:
    """验证订阅登录形态供应商无需端点即可创建。Args: llm_context。"""
    response = await llm_context.client.post(PROVIDERS, json=_codex_body())
    assert response.status_code == HTTP_CREATED, response.text
    created = data_of(response)
    assert created["kind"] == "codex_oauth"
    assert created["base_url"] == ""
    assert created["api_key_hint"] == ""
    assert created["options"] == {"default_effort": "high"}


async def test_a_login_based_provider_cannot_be_probed(
    llm_context: AppContext,
) -> None:
    """验证无端点供应商拒绝执行连通性探测。Args: llm_context。"""
    created = data_of(
        await llm_context.client.post(PROVIDERS, json=_codex_body())
    )
    response = await llm_context.client.post(
        f"{PROVIDERS}/{created['id']}:probe"
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_a_login_based_provider_serves_the_assistant(
    llm_context: AppContext,
) -> None:
    """验证订阅登录形态供应商可分配给助手对话用途。Args: llm_context。"""
    created = data_of(
        await llm_context.client.post(PROVIDERS, json=_codex_body())
    )
    response = await llm_context.client.put(
        f"{PURPOSES}/assistant.chat",
        json={"provider_id": created["id"], "model_name": "gpt-5-codex"},
    )
    assert response.status_code == 200, response.text


async def test_a_login_based_provider_serves_both_consumers(
    llm_context: AppContext,
) -> None:
    """验证订阅登录形态供应商支持助手与知识库双消费方。Args: llm_context。"""
    created = data_of(
        await llm_context.client.post(PROVIDERS, json=_codex_body())
    )
    for purpose in ("assistant.chat", "knowledge.chat"):
        response = await llm_context.client.put(
            f"{PURPOSES}/{purpose}",
            json={"provider_id": created["id"], "model_name": "gpt-5-codex"},
        )
        assert response.status_code == httpx.codes.OK, response.text


async def test_a_login_based_provider_is_refused_for_embeddings(
    llm_context: AppContext,
) -> None:
    """验证订阅登录形态供应商拒绝分配嵌入用途。Args: llm_context。"""
    created = data_of(
        await llm_context.client.post(PROVIDERS, json=_codex_body())
    )
    response = await llm_context.client.put(
        f"{PURPOSES}/knowledge.embedding",
        json={"provider_id": created["id"], "model_name": "gpt-5-codex"},
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_an_update_that_breaks_the_shape_is_rejected(
    llm_context: AppContext,
) -> None:
    """验证破坏供应商形态约束的模型更新被拒绝。Args: llm_context。"""
    created = data_of(
        await llm_context.client.post(PROVIDERS, json=_codex_body())
    )
    response = await llm_context.client.patch(
        f"{PROVIDERS}/{created['id']}",
        json={"models": [{"name": "e", "kind": "embedding", "dimensions": 8}]},
    )
    assert response.status_code == HTTP_BAD_REQUEST


async def test_the_internal_catalog_carries_the_kind_and_options(
    llm_context: AppContext, settings: Any
) -> None:
    """验证内部目录包含供应商类型与扩展选项。Args: llm_context, settings。"""
    await llm_context.client.post(PROVIDERS, json=_codex_body())
    body = data_of(
        await llm_context.client.get(
            CATALOG,
            headers={
                "X-Service-Key": settings.edge_service_key.get_secret_value()
            },
        )
    )
    provider = body["providers"][0]
    assert provider["kind"] == "codex_oauth"
    assert provider["api_key"] == ""
    assert provider["options"] == {"default_effort": "high"}


async def test_the_kind_catalog_describes_what_to_configure(
    llm_context: AppContext,
) -> None:
    """验证供应商类型目录返回完整表单配置元数据。Args: llm_context。"""
    listed = data_of(await llm_context.client.get(KINDS))
    by_code = {one["code"]: one for one in listed}
    assert by_code["openai_compat"]["is_endpoint_required"] is True
    assert by_code["openai_compat"]["presets"][0]["code"] == "dashscope"
    codex = by_code["codex_oauth"]
    assert codex["is_endpoint_required"] is False
    assert codex["is_login_required"] is True
    assert codex["consumers"] == ["assistant", "knowledge"]
    assert codex["efforts"] == ["low", "medium", "high", "xhigh"]


async def test_the_kind_catalog_lists_the_rerank_dialects(
    llm_context: AppContext,
) -> None:
    """验证类型目录按类型返回支持的重排方言清单。Args: llm_context。"""
    listed = data_of(await llm_context.client.get(KINDS))
    by_code = {one["code"]: one for one in listed}
    dialects = by_code["openai_compat"]["rerank_dialects"]
    assert [one["code"] for one in dialects] == ["jina", "dashscope"]
    assert all(one["label"] for one in dialects)
    assert by_code["codex_oauth"]["rerank_dialects"] == []
    assert "rerank" in by_code["openai_compat"]["model_kinds"]
    assert "rerank" not in by_code["codex_oauth"]["model_kinds"]


async def test_mineru_assignment_delivers_parse_options_to_internal_catalog(
    llm_context: AppContext, settings: Any
) -> None:
    """验证 MinerU 解析用途将选项与密钥下发至内部目录。

    Args: llm_context, settings。
    """
    options = {"lang": "ch", "table_enabled": True, "formula_enabled": False}
    provider = await _create(
        llm_context.client,
        kind="mineru",
        name="MinerU",
        models=[{"kind": "parser", "name": "pipeline"}],
        options=options,
    )
    assert "api_key" not in provider
    assigned = await llm_context.client.put(
        f"{PURPOSES}/knowledge.parse",
        json={"provider_id": provider["id"], "model_name": "pipeline"},
    )
    assert assigned.status_code == httpx.codes.OK
    catalog = data_of(
        await llm_context.client.get(
            CATALOG,
            headers={
                "X-Service-Key": settings.edge_service_key.get_secret_value()
            },
        )
    )
    assert catalog["assignments"][0]["purpose"] == "knowledge.parse"
    assert catalog["providers"][0]["options"] == options
    assert catalog["providers"][0]["api_key"] == "sk-very-secret-1234"


async def test_model_effort_round_trips_and_legacy_updates_preserve_it(
    llm_context: AppContext, settings: Any
) -> None:
    """验证推理档位字段可往返读写且旧格式更新予以保留。

    Args: llm_context, settings。
    """
    model = {"name": "qa-chat", "kind": "chat"}
    field = "knowledge_reasoning_effort"
    saved = await _create(
        llm_context.client, models=[{**model, field: "medium"}]
    )
    url = f"{PROVIDERS}/{saved['id']}"
    assert saved["models"][0][field] == "medium"
    legacy = await llm_context.client.patch(url, json={"models": [model]})
    assert data_of(legacy)["models"][0][field] == "medium"
    catalog = await llm_context.client.get(
        CATALOG,
        headers={"X-Service-Key": settings.edge_service_key.get_secret_value()},
    )
    assert data_of(catalog)["providers"][0]["models"][0][field] == "medium"
    cleared = await llm_context.client.patch(
        url, json={"models": [{**model, field: None}]}
    )
    assert data_of(cleared)["models"][0][field] is None

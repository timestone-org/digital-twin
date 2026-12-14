"""同进程下双方路由、公开契约、鉴权与摘流的兼容性。"""

import json
import re
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from conftest import HeaderFactory
from fastapi import FastAPI
from pydantic import SecretStr, ValidationError
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from ai_assistant import app as assistant_app
from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.settings import Settings as AssistantSettings
from ai_server import __main__ as entrypoint
from ai_server.app import build_app
from ai_server.settings import Settings
from knowledge_server import app as knowledge_app
from knowledge_server.apps.speech.services.protocol import (
    AUTH_SUBPROTOCOL,
    CLOSE_ASR_UNAVAILABLE,
    CLOSE_UNAUTHENTICATED,
    SPEECH_WS_PATH,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.settings import Settings as KnowledgeSettings
from lib.lifespan import LifespanRunner
from lib.web import ReadinessProbe
from llmcore.catalog import EMPTY_CATALOG
from llmcore.catalog_client import CatalogClient

SERVICE_DIR = Path(__file__).resolve().parents[3]


@pytest.fixture
def knowledge_settings(settings: AssistantSettings) -> KnowledgeSettings:
    return KnowledgeSettings(
        postgres_host=settings.postgres_host,
        postgres_user=settings.postgres_user,
        postgres_password=settings.postgres_password,
        postgres_db=settings.postgres_db,
        redis_host=settings.redis_host,
        objectstore_endpoint="http://objectstore:9000",
        objectstore_bucket="fixture",
        objectstore_access_key=SecretStr("fixture"),
        objectstore_secret_key=SecretStr("s" * 32),
        edge_signing_secret=settings.edge_signing_secret,
        edge_service_key=settings.edge_service_key,
        platform_base_url=settings.platform_base_url,
        llm_catalog_timeout_s=settings.llm_catalog_timeout_s,
        llm_catalog_refresh_s=settings.llm_catalog_refresh_s,
        asr_enabled=False,
    )


@pytest.fixture
def application(
    settings: AssistantSettings, knowledge_settings: KnowledgeSettings
) -> FastAPI:
    return build_app(
        Settings(), assistant=settings, knowledge=knowledge_settings
    )


@pytest.mark.parametrize("feature", ["assistant", "knowledge"])
def test_each_public_contract_matches_its_baseline(
    application: FastAPI, feature: str
) -> None:
    client = TestClient(application)
    base = f"/api/v1/{feature}"
    expected = json.loads(
        (SERVICE_DIR / feature / "openapi.json").read_text(encoding="utf-8")
    )
    assert client.get(f"{base}/openapi.json").json() == expected
    assert f"{base}/openapi.json" in client.get(f"{base}/docs").text
    assert f"{base}/openapi.json" in client.get(f"{base}/redoc").text


@pytest.mark.parametrize(
    ("feature", "unrelated_permission"),
    [("assistant", KNOWLEDGE_USE), ("knowledge", ASSISTANT_USE)],
)
def test_each_feature_keeps_its_permission_codes(
    application: FastAPI,
    sign: HeaderFactory,
    feature: str,
    unrelated_permission: str,
) -> None:
    client = TestClient(application)
    response = client.get(
        f"/api/v1/{feature}/capabilities",
        headers=sign((unrelated_permission,)),
    )
    assert response.status_code == 403


def test_readiness_is_scoped_until_the_shared_withdrawal(
    settings: AssistantSettings,
    knowledge_settings: KnowledgeSettings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        assistant_app,
        "_probes",
        lambda _: (ReadinessProbe("redis", AsyncMock(return_value=True)),),
    )
    monkeypatch.setattr(
        knowledge_app,
        "_probes",
        lambda _: (ReadinessProbe("redis", AsyncMock(return_value=False)),),
    )
    monkeypatch.setattr(knowledge_app, "read_schema_facts", AsyncMock())
    fetch = AsyncMock(return_value=EMPTY_CATALOG)
    monkeypatch.setattr(CatalogClient, "fetch", fetch)

    application = build_app(
        Settings(), assistant=settings, knowledge=knowledge_settings
    )
    runner: LifespanRunner = application.state.lifespan_runner
    with TestClient(application) as client:
        fetch.assert_awaited_once()
        assert client.get("/api/v1/assistant/ready").json() == {
            "status": "ready"
        }
        assert client.get("/api/v1/knowledge/ready").json() == {
            "status": "not_ready",
            "failed": ["redis"],
        }
        assert client.get("/api/v1/ai/ready").json() == {
            "status": "not_ready",
            "failed": ["knowledge:redis"],
        }
        runner.withdraw()
        for feature in ("assistant", "knowledge", "ai"):
            assert client.get(f"/api/v1/{feature}/ready").json() == {
                "status": "not_ready",
                "reason": "shutting_down",
            }
            assert client.get(f"/api/v1/{feature}/health").json() == {
                "status": "alive"
            }


@pytest.mark.parametrize(
    ("permissions", "close_code"),
    [
        ((ASSISTANT_USE,), CLOSE_UNAUTHENTICATED),
        ((KNOWLEDGE_USE,), CLOSE_ASR_UNAVAILABLE),
    ],
)
def test_speech_resolves_knowledge_context_before_websocket_accept(
    application: FastAPI,
    sign: HeaderFactory,
    monkeypatch: pytest.MonkeyPatch,
    permissions: tuple[str, ...],
    close_code: int,
) -> None:
    monkeypatch.setattr(
        CatalogClient, "fetch", AsyncMock(return_value=EMPTY_CATALOG)
    )
    client = TestClient(application)
    with (
        pytest.raises(WebSocketDisconnect) as refused,
        client.websocket_connect(
            SPEECH_WS_PATH,
            headers=sign(permissions),
            subprotocols=[AUTH_SUBPROTOCOL, "test-token"],
        ),
    ):
        pass
    assert refused.value.code == close_code


@pytest.mark.parametrize("feature", ["assistant", "knowledge"])
def test_entrypoint_constructs_only_the_enabled_api(
    monkeypatch: pytest.MonkeyPatch,
    settings: AssistantSettings,
    knowledge_settings: KnowledgeSettings,
    feature: str,
) -> None:
    monkeypatch.setenv("AI_APP_ROLE", "api")
    monkeypatch.delenv("AI_APP_HTTP_PORT", raising=False)
    monkeypatch.setenv("AI_ASSISTANT_ENABLED", str(feature == "assistant"))
    monkeypatch.setenv("AI_KNOWLEDGE_ENABLED", str(feature == "knowledge"))
    settings = settings.model_copy(
        update={"knowledge_base_url": "http://ai-server:8009"}
    )
    selected = (
        settings if feature == "assistant" else knowledge_settings
    ).model_copy(update={"app_role": "worker"})

    def load(factory: type[object]) -> object:
        if factory is Settings:
            return Settings()
        assert factory is type(selected)
        return selected

    def serve(app: FastAPI, supplied: Settings) -> None:
        assert supplied.app_http_port == 8009
        assert (
            getattr(app.state, f"{feature}_container").settings.app_role
            == "api"
        )
        if feature == "assistant":
            assert app.state.assistant_container.knowledge is None
        client = TestClient(app)
        absent = "knowledge" if feature == "assistant" else "assistant"
        assert client.get(f"/api/v1/{feature}/health").status_code == 200
        assert client.get(f"/api/v1/{absent}/health").status_code == 404

    monkeypatch.setattr(entrypoint, "load_settings_or_exit", load)
    monkeypatch.setattr(entrypoint, "serve_http", serve)
    entrypoint.main()


def test_worker_uses_the_same_entrypoint_without_loading_assistant(
    monkeypatch: pytest.MonkeyPatch, knowledge_settings: KnowledgeSettings
) -> None:
    worker = AsyncMock()
    runtime = Settings(app_role="worker", app_instance="test-worker")

    def load(factory: type[object]) -> object:
        if factory is Settings:
            return runtime
        assert factory is KnowledgeSettings
        return knowledge_settings

    monkeypatch.setattr(entrypoint, "load_settings_or_exit", load)
    monkeypatch.setattr(entrypoint, "run_worker", worker)
    entrypoint.main()
    worker.assert_awaited_once_with(
        knowledge_settings.model_copy(
            update={
                "app_name": "ai-server",
                "app_role": "worker",
                "app_instance": "test-worker",
            }
        )
    )


@pytest.mark.parametrize(
    ("role", "is_assistant_enabled", "is_knowledge_enabled"),
    [("api", False, False), ("worker", True, False), ("unknown", True, True)],
)
def test_incompatible_role_and_feature_combinations_are_rejected(
    role: str, is_assistant_enabled: bool, is_knowledge_enabled: bool
) -> None:
    with pytest.raises(ValidationError):
        Settings(
            app_role=role,
            assistant_enabled=is_assistant_enabled,
            knowledge_enabled=is_knowledge_enabled,
        )


def test_management_uses_the_original_url_and_permissions_in_one_application(
    application: FastAPI, sign: HeaderFactory
) -> None:
    client = TestClient(application)
    path = "/api/v1/platform/llm-provider-kinds"
    assert client.get(path, headers=sign((ASSISTANT_USE,))).status_code == 403
    assert client.get(path, headers=sign(("llm:view",))).status_code == 200
    denied = client.post(
        "/api/v1/platform/llm-providers", headers=sign(("llm:view",)), json={}
    )
    assert denied.status_code == 403
    assert client.get("/internal/v1/platform/llm-catalog").is_error


def test_point_inference_is_internal_and_checks_signature_before_io(
    application: FastAPI, sign: HeaderFactory, settings: AssistantSettings
) -> None:
    client = TestClient(application)
    path = "/internal/v1/ai/point-embeddings"
    assert client.get(path, headers=sign(("llm:manage",))).status_code == 401
    headers = {"X-Service-Key": settings.edge_service_key.get_secret_value()}
    response = client.post(
        path + ":embed",
        headers=headers,
        json={"texts": ["x"] * 33, "signature": "a" * 64},
    )
    assert response.status_code == 400
    assert path not in application.openapi()["paths"]


def test_all_public_ai_operations_are_blocked_by_no_ai_gateway(
    application: FastAPI,
) -> None:
    """新增 AI 地址必须落入网关的禁用范围。Args: application。"""
    policy = SERVICE_DIR.parents[2] / "docker/nginx/disable-ai.conf"
    patterns = re.findall(
        r'if\s*\(\$uri\s*~\s*"([^"]+)"\)\s*\{\s*return 418;\s*\}',
        policy.read_text(encoding="utf-8"),
    )
    paths = set(application.openapi()["paths"])
    assert "/api/v1/platform/llm-providers" in paths
    assert "/api/v1/assistant/sessions" in paths
    assert "/api/v1/knowledge/knowledge-bases" in paths
    missing = {
        path
        for path in paths
        if not any(re.search(pat, path) for pat in patterns)
    }
    assert not missing

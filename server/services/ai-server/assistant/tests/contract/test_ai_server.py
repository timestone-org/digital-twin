"""同进程下双方路由、公开契约、鉴权与摘流的兼容性。"""

import asyncio
import json
import re
import uuid
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from conftest import HeaderFactory
from fastapi import FastAPI
from pydantic import SecretStr, ValidationError
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from ai_assistant import app as assistant_app
from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.settings import Settings as AssistantSettings
from ai_assistant.upstream.knowledge import KnowledgeUnavailable
from ai_server import __main__ as entrypoint
from ai_server.app import build_app
from ai_server.apps.runtime_params import services as runtime_services
from ai_server.apps.runtime_params.schemas import Changes, Override
from ai_server.settings import Settings
from knowledge_server import app as knowledge_app
from knowledge_server import deps as knowledge_deps
from knowledge_server.apps.speech.services.protocol import (
    AUTH_SUBPROTOCOL,
    CLOSE_ASR_UNAVAILABLE,
    CLOSE_UNAUTHENTICATED,
    SPEECH_WS_PATH,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.settings import Settings as KnowledgeSettings
from lib.auth import CallerContext
from lib.errors import ValidationFailed
from lib.lifespan import LifespanRunner
from lib.utils.timeutils import utcnow
from lib.web import ReadinessProbe
from llmcore.catalog import EMPTY_CATALOG
from llmcore.catalog_client import CatalogClient

SERVICE_DIR = Path(__file__).resolve().parents[3]  # 服务根目录


@pytest.fixture
def knowledge_settings(settings: AssistantSettings) -> KnowledgeSettings:
    """构造复用助手测试凭据的知识库测试配置。

    Args: settings。
    """
    return KnowledgeSettings(
        db_host=settings.db_host,
        db_user=settings.db_user,
        db_password=settings.db_password,
        db_name=settings.db_name,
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
    """构造包含助手与知识库功能的测试应用。

    Args: settings, knowledge_settings。
    """
    return build_app(
        Settings(), assistant=settings, knowledge=knowledge_settings
    )


@pytest.mark.parametrize("feature", ["assistant", "knowledge"])
def test_each_public_contract_matches_its_baseline(
    application: FastAPI, feature: str
) -> None:
    """验证各功能对外契约及文档入口与基线文件一致。

    Args: application, feature。
    """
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
    """验证各功能仅接受各自独立的权限码。

    Args: application, sign, feature, unrelated_permission。
    """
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
    """验证就绪探针按功能隔离且摘流时统一转为未就绪。

    Args: settings, knowledge_settings, monkeypatch。
    """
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
    """验证语音 WebSocket 在建连前完成知识库鉴权与可用性校验。

    Args: application, sign, monkeypatch, permissions, close_code。
    """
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
        ) as ws,
    ):
        ws.receive_text()
    assert refused.value.code == close_code


@pytest.mark.parametrize("feature", ["assistant", "knowledge"])
def test_entrypoint_constructs_only_the_enabled_api(
    monkeypatch: pytest.MonkeyPatch,
    settings: AssistantSettings,
    knowledge_settings: KnowledgeSettings,
    feature: str,
) -> None:
    """验证服务入口仅装配已启用的 API 功能模块。

    Args: monkeypatch, settings, knowledge_settings, feature。
    """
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
        """按配置类型返回预设配置对象。Args: factory。"""
        if factory is Settings:
            return Settings()
        assert factory is type(selected)
        return selected

    def serve(app: FastAPI, supplied: Settings) -> None:
        """校验启动应用端口与已启用功能的挂载状态。Args: app, supplied。"""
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

    monkeypatch.setattr(entrypoint, "configured", lambda defaults: defaults)
    monkeypatch.setattr(entrypoint, "load_settings_or_exit", load)
    monkeypatch.setattr(entrypoint, "serve_http", serve)
    entrypoint.main()


def test_worker_uses_the_same_entrypoint_without_loading_assistant(
    monkeypatch: pytest.MonkeyPatch, knowledge_settings: KnowledgeSettings
) -> None:
    """验证 worker 角色复用统一入口且不加载助手模块。

    Args: monkeypatch, knowledge_settings。
    """
    worker = AsyncMock()
    runtime = Settings(app_role="worker", app_instance="test-worker")

    def load(factory: type[object]) -> object:
        """按配置类型返回预设配置对象。Args: factory。"""
        if factory is Settings:
            return runtime
        assert factory is KnowledgeSettings
        return knowledge_settings

    monkeypatch.setattr(entrypoint, "configured", lambda defaults: defaults)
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
    """验证不兼容的运行角色与功能开关组合会被配置校验拒绝。

    Args: role, is_assistant_enabled, is_knowledge_enabled。
    """
    with pytest.raises(ValidationError):
        Settings(
            app_role=role,
            assistant_enabled=is_assistant_enabled,
            knowledge_enabled=is_knowledge_enabled,
        )


def test_management_uses_the_original_url_and_permissions_in_one_application(
    application: FastAPI, sign: HeaderFactory
) -> None:
    """验证管理接口在统一应用中保持原有路径与权限约束。

    Args: application, sign。
    """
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
    """验证点位推理接口仅对内部开放并先校验请求约束。

    Args: application, sign, settings。
    """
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
    """验证所有公开 AI 路由均被禁用 AI 的网关规则拦截。

    Args: application。
    """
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


def test_assistant_timeout_follow_and_explicit_pinning(
    settings: AssistantSettings,
) -> None:
    """验证视觉与嵌入超时支持跟随默认值或显式固定。

    Args: settings。
    """
    high_default = settings.model_copy(update={"model_timeout_s": 900.0})
    items = {
        item.key: item for item in runtime_services.describe(high_default, {})
    }
    assert items["vision_timeout_s"].default_value == 0.0
    assert items["embedding_timeout_s"].default_value == 0.0
    assert (
        items["embedding_timeout_s"].value
        <= items["embedding_timeout_s"].maximum
    )

    now = utcnow()
    stored = {
        "model_timeout_s": Override(
            value=300.0, previous=120.0, actor="u1", username="alice", time=now
        ),
        "vision_timeout_s": Override(
            value=120.0, previous=0.0, actor="u1", username="alice", time=now
        ),
    }
    applied = runtime_services._apply(settings, stored)
    assert applied.model_timeout_s == 300.0
    assert applied.vision_timeout_s == 120.0
    assert applied.embedding_timeout_s is None

    cleared = runtime_services._apply(
        settings.model_copy(update={"vision_timeout_s": 45.0}),
        {
            "vision_timeout_s": Override(
                value=0.0, previous=45.0, actor="u1", username="alice", time=now
            )
        },
    )
    assert cleared.vision_timeout_s is None


def test_runtime_params_validation_actor_guard_and_rfc3339(
    settings: AssistantSettings, knowledge_settings: KnowledgeSettings
) -> None:
    """验证运行参数校验、操作者识别与时间序列化契约。

    Args: settings, knowledge_settings。
    """
    uid = uuid.uuid4()
    v1 = CallerContext(
        user_id=uid, username=str(uid), role="admin", permissions=frozenset()
    )
    v2 = CallerContext(
        user_id=uid, username="operator", role="admin", permissions=frozenset()
    )
    assert runtime_services._account_name(v1, str(uid)) is None
    assert runtime_services._account_name(v2, str(uid)) == "operator"

    with pytest.raises(ValidationFailed) as zero_tail:
        runtime_services.validate_changes(
            knowledge_settings, Changes(values={"asr_tail_silence_s": 0.0})
        )
    assert zero_tail.value.details[0].field == "values.asr_tail_silence_s"

    now = utcnow()
    with pytest.raises(ValidationFailed) as wide_chunk:
        runtime_services._apply(
            knowledge_settings,
            {
                "chunk_min_tokens": Override(
                    value=600, previous=80, actor="u1", username=None, time=now
                )
            },
        )
    assert wide_chunk.value.details[0].field == "values.chunk_min_tokens"

    stored = {
        "model_timeout_s": Override(
            value=300.0, previous=120.0, actor="u1", username="alice", time=now
        )
    }
    model_item = next(
        i
        for i in runtime_services.describe(settings, stored)
        if i.key == "model_timeout_s"
    )
    ts = model_item.model_dump(mode="json")["updated_at"]
    assert isinstance(ts, str)
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", ts)


async def test_unified_app_routes_knowledge_calls_in_process_over_asgi(
    settings: AssistantSettings,
    knowledge_settings: KnowledgeSettings,
    sign: HeaderFactory,
) -> None:
    """验证同进程装配时助手经 ASGI 直连知识库并保留权限边界与禁用语义。

    Args: settings, knowledge_settings, sign。
    """
    enabled = build_app(
        Settings(),
        assistant=settings.model_copy(
            update={"knowledge_base_url": "http://ai-server:8009"}
        ),
        knowledge=knowledge_settings,
    )
    knowledge_client = enabled.state.assistant_container.knowledge
    assert knowledge_client is not None
    with pytest.raises(Exception, match="403"):
        await knowledge_client.list_bases(sign((ASSISTANT_USE,)))
    await knowledge_client.close()

    disabled = build_app(
        Settings(),
        assistant=settings.model_copy(update={"knowledge_base_url": ""}),
        knowledge=knowledge_settings,
    )
    assert disabled.state.assistant_container.knowledge is None


async def test_unified_app_shares_identical_redis_pool_and_closes_once(
    settings: AssistantSettings,
    knowledge_settings: KnowledgeSettings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证同配置三方共用单个 Redis 连接池且停机只关闭一次，异配置独立隔离。

    Args: settings, knowledge_settings, monkeypatch。
    """
    shared_app = build_app(
        Settings(), assistant=settings, knowledge=knowledge_settings
    )
    assistant_c = shared_app.state.assistant_container
    knowledge_c = shared_app.state.knowledge_container
    catalog_c = shared_app.state.catalog_container

    assert assistant_c.cache is knowledge_c.cache
    assert catalog_c.cache is assistant_c.cache
    assert (
        assistant_c.idempotency.namespace != knowledge_c.idempotency.namespace
    )
    assert catalog_c.idempotency.namespace != assistant_c.idempotency.namespace

    close_calls = 0

    async def record_close() -> None:
        """累计共享缓存关闭调用次数。"""
        nonlocal close_calls
        close_calls += 1

    monkeypatch.setattr(assistant_c.cache._client, "aclose", record_close)
    cache_hooks = [
        hook
        for hook in shared_app.state.lifespan_runner.hooks
        if hook.name.startswith("cache")
    ]
    assert len(cache_hooks) == 1
    assert cache_hooks[0].shutdown == assistant_c.cache.close
    assert cache_hooks[0].shutdown is not None
    await cache_hooks[0].shutdown()
    assert close_calls == 1

    split_app = build_app(
        Settings(catalog_redis_db=2),
        assistant=settings,
        knowledge=knowledge_settings,
    )
    assert (
        split_app.state.assistant_container.cache
        is split_app.state.knowledge_container.cache
    )
    assert (
        split_app.state.catalog_container.cache
        is not split_app.state.assistant_container.cache
    )
    split_cache_hooks = [
        hook
        for hook in split_app.state.lifespan_runner.hooks
        if hook.name.startswith("cache")
    ]
    assert len(split_cache_hooks) == 2


def test_entrypoint_loads_both_modules_through_configured_pair(
    monkeypatch: pytest.MonkeyPatch,
    settings: AssistantSettings,
    knowledge_settings: KnowledgeSettings,
) -> None:
    """验证双模块同时启用时入口通过单次成对加载读取运行参数。

    Args: monkeypatch, settings, knowledge_settings。
    """
    monkeypatch.setenv("AI_APP_ROLE", "api")
    monkeypatch.setenv("AI_ASSISTANT_ENABLED", "true")
    monkeypatch.setenv("AI_KNOWLEDGE_ENABLED", "true")
    pair_calls: list[tuple[object, object]] = []

    def load(factory: type[object]) -> object:
        """按配置类型返回对应预设测试配置。Args: factory。"""
        if factory is Settings:
            return Settings()
        if factory is AssistantSettings:
            return settings
        assert factory is KnowledgeSettings
        return knowledge_settings

    def fake_pair(
        assistant_cfg: AssistantSettings, knowledge_cfg: KnowledgeSettings
    ) -> tuple[AssistantSettings, KnowledgeSettings]:
        """记录成对加载调用并原样返回配置。

        Args: assistant_cfg, knowledge_cfg。
        """
        pair_calls.append((assistant_cfg, knowledge_cfg))
        return assistant_cfg, knowledge_cfg

    monkeypatch.setattr(entrypoint, "load_settings_or_exit", load)
    monkeypatch.setattr(entrypoint, "configured_pair", fake_pair)
    monkeypatch.setattr(entrypoint, "serve_http", lambda _app, _s: None)
    entrypoint.main()
    assert pair_calls == [(settings, knowledge_settings)]


async def test_in_process_knowledge_translates_500_and_enforces_timeout(
    settings: AssistantSettings,
    knowledge_settings: KnowledgeSettings,
    sign: HeaderFactory,
) -> None:
    """验证同进程 ASGI 传输层将未处理 500 转为领域异常并严格执行超时。

    Args: settings, knowledge_settings, sign。
    """
    app = build_app(
        Settings(),
        assistant=settings.model_copy(
            update={
                "knowledge_base_url": "http://ai-server:8009",
                "knowledge_timeout_s": 0.05,
            }
        ),
        knowledge=knowledge_settings,
    )
    knowledge_client = app.state.assistant_container.knowledge
    assert knowledge_client is not None

    async def crash_session() -> object:
        """模拟知识库依赖抛出未处理运行时异常。"""
        raise RuntimeError("boom")

    app.dependency_overrides[knowledge_deps.get_session] = crash_session
    try:
        with pytest.raises(KnowledgeUnavailable) as raised_500:
            await knowledge_client.list_bases(sign((KNOWLEDGE_USE,)))
        assert raised_500.value.upstream_status == 500
        assert "知识库暂时不可用" in str(raised_500.value)

        async def slow_session() -> object:
            """模拟超过客户端读取超时的慢查询依赖。"""
            await asyncio.sleep(1.0)
            return object()

        app.dependency_overrides[knowledge_deps.get_session] = slow_session
        with pytest.raises(KnowledgeUnavailable) as raised_timeout:
            await knowledge_client.list_bases(sign((KNOWLEDGE_USE,)))
        assert isinstance(raised_timeout.value.__cause__, httpx.ReadTimeout)
        assert raised_timeout.value.upstream_status is None
    finally:
        app.dependency_overrides.clear()
        await knowledge_client.close()

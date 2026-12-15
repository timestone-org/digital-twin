"""ai_server 共享运行时：目录容器、运行参数双端契约、点位嵌入与供应商边界。"""

import uuid
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from ai_assistant.settings import Settings as AssistantSettings
from ai_server.apps.llm_providers import deps as llm_deps
from ai_server.apps.llm_providers.enums import PROVIDER_KIND_FUNASR
from ai_server.apps.llm_providers.errors import (
    LlmProviderNotFound,
    LlmProvidersDisabled,
    LlmProviderShapeRejected,
)
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.services import provider_service
from ai_server.apps.point_embeddings import api as point_api
from ai_server.apps.point_embeddings.services import PointEmbeddingProfile
from ai_server.apps.runtime_params import api as params_api
from ai_server.apps.runtime_params import services as params_services
from ai_server.apps.runtime_params.catalog import Spec
from ai_server.apps.runtime_params.schemas import Changes
from ai_server.catalog_container import LlmParts, build_catalog_container
from ai_server.settings import Settings as AISettings
from knowledge_server.settings import Settings as KnowledgeSettings
from lib.auth import CallerContext
from lib.crypto import SecretCipher
from lib.errors import Conflict, DependencyUnavailable, ValidationFailed
from llmcore.catalog import ModelCatalog
from llmcore.embedding_wire import EmbeddingRequest
from llmcore.endpoints import EmbeddingEndpoint

SECRET_32 = "unit-secret-0123456789abcdefghij"


def _caller() -> CallerContext:
    return CallerContext(
        user_id=uuid.uuid4(),
        username="ops",
        role="admin",
        permissions=frozenset({"knowledge:manage", "assistant:manage"}),
    )


def _knowledge_settings() -> KnowledgeSettings:
    return KnowledgeSettings(
        postgres_host="localhost",
        postgres_user="dt",
        postgres_password=SecretStr("dt"),
        postgres_db="dt",
        redis_host="localhost",
        objectstore_endpoint="http://localhost:9000",
        objectstore_bucket="bucket-1",
        objectstore_access_key="access-1",
        objectstore_secret_key=SecretStr("secret-12345678"),
        edge_signing_secret=SecretStr(SECRET_32),
        edge_service_key=SecretStr(SECRET_32),
    )


def _assistant_settings() -> AssistantSettings:
    return AssistantSettings(
        postgres_host="localhost",
        postgres_user="dt",
        postgres_password=SecretStr("dt"),
        postgres_db="dt",
        redis_host="localhost",
        edge_signing_secret=SecretStr(SECRET_32),
        edge_service_key=SecretStr(SECRET_32),
    )


def _request_with_state(**attrs: object) -> Request:
    app = FastAPI()
    for key, value in attrs.items():
        setattr(app.state, key, value)
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [],
            "app": app,
        }
    )


class _FakeParamStore:
    def __init__(self, *, is_width_supported: bool = True) -> None:
        self.saved: dict[str, object] = {}
        self.is_width_supported = is_width_supported

    async def read_overrides(
        self, _session: AsyncSession, *, should_lock: bool = False
    ) -> dict[str, object]:
        assert isinstance(should_lock, bool)
        return dict(self.saved)

    async def append_overrides(
        self,
        _session: AsyncSession,
        overrides: dict[str, object],
        _actor_id: str,
    ) -> None:
        self.saved = dict(overrides)

    async def supports_width(self, _session: AsyncSession, _width: int) -> bool:
        return self.is_width_supported


class _FakeCatalogCache:
    def __init__(self, dimensions: int | None) -> None:
        self._dimensions = dimensions

    async def confirm_current(self) -> ModelCatalog:
        if self._dimensions is None:
            return ModelCatalog.from_wire({})
        return ModelCatalog.from_wire(
            {
                "providers": [
                    {
                        "id": "p-1",
                        "name": "Embed",
                        "kind": "openai_compat",
                        "base_url": "http://embed/v1",
                        "api_key": "k",
                        "is_enabled": True,
                        "models": [
                            {
                                "name": "emb",
                                "kind": "embedding",
                                "dimensions": self._dimensions,
                            }
                        ],
                    }
                ],
                "assignments": [
                    {
                        "purpose": "knowledge.embedding",
                        "provider_id": "p-1",
                        "model_name": "emb",
                    }
                ],
            }
        )


async def test_catalog_container_requires_owner_and_wires_llm_parts() -> None:
    with pytest.raises(ValueError, match="至少启用一个"):
        build_catalog_container(AISettings(), None)

    owner = SimpleNamespace(
        settings=_assistant_settings(),
        database=SimpleNamespace(session=lambda: None),
    )
    container = build_catalog_container(
        AISettings(llm_provider_secret=SecretStr(SECRET_32)),
        cast("Any", owner),
    )
    try:
        assert container.llm.cipher is not None
        assert container.llm.credentials is not None
        assert container.llm.device_login is not None
        assert container.llm.oauth_http is not None
        assert [h.name for h in container.hooks()] == [
            "catalog_cache",
            "llm_oauth",
        ]
    finally:
        assert container.llm.oauth_http is not None
        await container.llm.oauth_http.aclose()
        await container.cache.close()


async def test_runtime_param_defaults_and_assignment_dimension_check() -> None:
    k_defaults = _knowledge_settings()
    a_defaults = _assistant_settings()
    k_container = cast(
        "Any",
        SimpleNamespace(
            settings=k_defaults, catalog=_FakeCatalogCache(dimensions=1024)
        ),
    )
    a_container = cast("Any", SimpleNamespace(settings=a_defaults))
    assert (
        params_api.knowledge_defaults(_request_with_state(), k_container)
        is k_defaults
    )
    assert (
        params_api.assistant_defaults(_request_with_state(), a_container)
        is a_defaults
    )
    await params_api.check_assignment(k_container, 1024)
    with pytest.raises(ValidationFailed, match="1024"):
        await params_api.check_assignment(k_container, 2048)


async def test_knowledge_runtime_param_write_and_revert(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    defaults = _knowledge_settings()
    store = _FakeParamStore(is_width_supported=True)
    monkeypatch.setattr(params_services, "knowledge_store", store)
    fake_session = cast("AsyncSession", object())

    @asynccontextmanager
    async def sessions():
        yield fake_session

    container = cast(
        "Any",
        SimpleNamespace(
            settings=defaults, catalog=_FakeCatalogCache(dimensions=2048)
        ),
    )
    actor = _caller()
    initial = await params_api.read_knowledge_params(
        fake_session, defaults, actor
    )
    assert any(item.key == "embedding_dimensions" for item in initial.data)
    written = await params_api.write_knowledge_params(
        sessions,
        defaults,
        actor,
        Changes(
            values={
                "embedding_dimensions": 2048,
                "office_preview_enabled": True,
            }
        ),
        container,
    )
    by_key = {item.key: item for item in written.data}
    assert by_key["embedding_dimensions"].value == 2048
    assert by_key["office_preview_enabled"].value is True
    reverted = await params_services.update(
        fake_session,
        defaults,
        actor,
        Changes(
            values={"office_preview_enabled": defaults.office_preview_enabled}
        ),
    )
    assert not next(
        i for i in reverted if i.key == "office_preview_enabled"
    ).is_overridden


async def test_knowledge_runtime_param_reset_conflict_and_mismatch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    defaults = _knowledge_settings()
    store = _FakeParamStore(is_width_supported=True)
    monkeypatch.setattr(params_services, "knowledge_store", store)
    fake_session = cast("AsyncSession", object())

    @asynccontextmanager
    async def sessions():
        yield fake_session

    actor = _caller()
    await params_services.update(
        fake_session,
        defaults,
        actor,
        Changes(values={"embedding_dimensions": 2048}),
    )
    with pytest.raises(Conflict, match="刷新后重试"):
        await params_services.update(
            fake_session, defaults, actor, None, allow_dimension_reset=False
        )

    mismatch_container = cast(
        "Any",
        SimpleNamespace(
            settings=defaults, catalog=_FakeCatalogCache(dimensions=2048)
        ),
    )
    with pytest.raises(ValidationFailed, match="2048"):
        await params_api.reset_knowledge_params(
            sessions, defaults, actor, mismatch_container
        )

    open_container = cast(
        "Any",
        SimpleNamespace(
            settings=defaults, catalog=_FakeCatalogCache(dimensions=None)
        ),
    )
    reset_resp = await params_api.reset_knowledge_params(
        sessions, defaults, actor, open_container
    )
    assert not any(item.is_overridden for item in reset_resp.data)


async def test_runtime_param_validation_rejects_unknown_combo_and_layout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    defaults = _knowledge_settings()
    store = _FakeParamStore(is_width_supported=False)
    monkeypatch.setattr(params_services, "knowledge_store", store)
    fake_session = cast("AsyncSession", object())

    with pytest.raises(ValidationFailed, match="可编辑范围内"):
        params_services.validate_changes(
            defaults, Changes(values={"unknown": 1})
        )
    with pytest.raises(ValidationFailed, match="嵌入输入窗口"):
        await params_services.update(
            fake_session,
            defaults,
            _caller(),
            Changes(
                values={
                    "embedding_max_input_tokens": 10,
                    "chunk_min_tokens": 20,
                }
            ),
        )
    with pytest.raises(ValidationFailed, match="向量表"):
        await params_services.update(
            fake_session,
            defaults,
            _caller(),
            Changes(values={"embedding_dimensions": 2048}),
        )
    bad_spec = Spec("postgres_password", "密钥", "", 0, 1, "hint", "text")
    with pytest.raises(ValueError, match="postgres_password"):
        params_services._default(bad_spec, defaults)


def test_configured_loader_reads_overrides_and_disposes_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    defaults = _knowledge_settings()
    store = _FakeParamStore(is_width_supported=True)
    monkeypatch.setattr(params_services, "knowledge_store", store)
    disposed: list[bool] = []

    class _FakeDb:
        def __init__(self, **_kwargs: object) -> None:
            pass

        @asynccontextmanager
        async def session(self):
            yield cast("AsyncSession", object())

        async def dispose(self) -> None:
            disposed.append(True)

    monkeypatch.setattr(params_services, "Database", _FakeDb)
    loaded = params_services.configured(defaults)
    assert loaded.embedding_dimensions == defaults.embedding_dimensions
    assert disposed == [True]


async def test_point_embeddings_embed_endpoint_succeeds_and_wraps_failures(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sig = "a" * 64
    profile = PointEmbeddingProfile(
        EmbeddingEndpoint(
            base_url="https://embed/v1",
            api_key=SecretStr("k"),
            model="m",
            timeout_s=1.0,
            dimensions=2,
        ),
        sig,
    )
    owner = cast(
        "Any",
        SimpleNamespace(database=object(), llm=SimpleNamespace(cipher=None)),
    )

    async def fake_profile(
        _db: object, _cipher: object
    ) -> PointEmbeddingProfile:
        return profile

    async def fake_embed(
        _profile: PointEmbeddingProfile, texts: list[str]
    ) -> list[list[float]]:
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(point_api, "load_profile", fake_profile)
    monkeypatch.setattr(point_api, "embed_texts", fake_embed)

    ok_resp = await point_api.embed(
        EmbeddingRequest(signature=sig, texts=["温度"]), owner
    )
    assert ok_resp.data.signature == sig
    assert ok_resp.data.vectors == [[1.0, 0.0]]

    async def boom(
        _profile: PointEmbeddingProfile, _texts: list[str]
    ) -> list[list[float]]:
        raise RuntimeError("upstream down")

    monkeypatch.setattr(point_api, "embed_texts", boom)
    with pytest.raises(DependencyUnavailable, match="点位嵌入暂不可用"):
        await point_api.embed(
            EmbeddingRequest(signature=sig, texts=["温度"]), owner
        )


def _funasr_row() -> LlmProvider:
    return LlmProvider(
        id=uuid.uuid4(),
        name="funasr-1",
        kind=PROVIDER_KIND_FUNASR,
        base_url="ws://funasr:10095",
        api_key_enc="corrupt-ciphertext",
        api_key_hint="…1234",
        is_enabled=True,
        extra_body_json=None,
        options_json=None,
        models_json=[
            "not-a-dict",
            {"name": 123, "kind": "asr"},
            {"name": "2pass", "kind": "asr"},
        ],
        notes="",
        updated_by="ops",
    )


async def test_provider_service_skips_bad_models_and_guards_funasr_decrypt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    row = _funasr_row()
    assert [m.name for m in provider_service.models_of(row)] == ["2pass"]

    async def return_row(_session: object, _pid: uuid.UUID) -> LlmProvider:
        return row

    monkeypatch.setattr(provider_service.crud.provider, "get", return_row)
    with pytest.raises(LlmProviderShapeRejected, match="无法解密"):
        await provider_service.stored_api_key(
            cast("AsyncSession", object()),
            row.id,
            cipher=SecretCipher(SECRET_32, label="test"),
        )


async def test_provider_deps_reject_missing_and_disabled_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def missing(_session: object, _pid: uuid.UUID) -> LlmProvider | None:
        return None

    monkeypatch.setattr(provider_service.crud.provider, "get", missing)
    with pytest.raises(LlmProviderNotFound):
        await provider_service._row(
            cast("AsyncSession", object()), uuid.uuid4()
        )
    with pytest.raises(LlmProviderNotFound):
        await llm_deps.get_login_provider(
            uuid.uuid4(), cast("AsyncSession", object())
        )
    disabled = cast("Any", SimpleNamespace(llm=LlmParts()))
    with pytest.raises(LlmProvidersDisabled):
        llm_deps.get_credentials(disabled)
    with pytest.raises(LlmProvidersDisabled):
        llm_deps.get_device_login(disabled)

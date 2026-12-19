"""LLM OAuth 续期、独立嵌入配置、MRL 维数校验、并发写竞争与幂等作用域单测。"""

import base64
import datetime as dt
import json
import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, cast

import httpx
import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import IntegrityError

from ai_assistant.settings import Settings
from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.api import llm_credentials
from ai_server.apps.llm_providers.errors import (
    LlmProviderInUse,
    LlmProviderNotFound,
    LlmProviderShapeRejected,
    LlmPurposeMismatch,
)
from ai_server.apps.llm_providers.models import (
    LlmAssignment,
    LlmProvider,
    LlmProviderCredential,
)
from ai_server.apps.llm_providers.schemas import (
    LlmAssignmentIn,
    LlmDeviceLoginStartOut,
    LlmModelIn,
    LlmProviderIn,
    LlmProviderUpdateIn,
)
from ai_server.apps.llm_providers.services import (
    CredentialStore,
    OAuthClient,
    assignment_service,
    provider_service,
)
from ai_server.apps.llm_providers.services.tokens import (
    CLAIMS_NAMESPACE,
    TokenBundle,
)
from lib.crypto import SecretCipher
from lib.testing import InMemoryCache

CIPHER = SecretCipher("k" * 32, label="test")
PROVIDER_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000101")
OTHER_PROVIDER_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000102")


def _jwt_with_claims(account_id: str, plan_type: str) -> str:
    header = (
        base64.urlsafe_b64encode(b'{"alg":"none"}').decode("ascii").rstrip("=")
    )
    payload_bytes = json.dumps(
        {
            CLAIMS_NAMESPACE: {
                "chatgpt_account_id": account_id,
                "chatgpt_plan_type": plan_type,
            }
        }
    ).encode("utf-8")
    payload = (
        base64.urlsafe_b64encode(payload_bytes).decode("ascii").rstrip("=")
    )
    return f"{header}.{payload}.sig"


class _ConstraintCause(Exception):
    def __init__(self, constraint_name: str) -> None:
        super().__init__(constraint_name)
        self.constraint_name = constraint_name


def _integrity_error(constraint_name: str) -> IntegrityError:
    wrapper = Exception(constraint_name)
    wrapper.__cause__ = _ConstraintCause(constraint_name)
    return IntegrityError("stmt", {}, wrapper)


async def test_oauth_refresh_preserves_identity_when_id_token_omitted() -> None:
    """续期响应省略 id_token 时应保留原 id_token、account_id 与 plan_type。"""
    previous = TokenBundle(
        access_token="at-old",
        refresh_token="rt-old",
        expires_at=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=5),
        id_token="id-old",
        account_id="acc-keep",
        plan_type="plus",
    )

    def reply(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"access_token": "at-new", "expires_in": 3600},
        )

    client = OAuthClient(
        httpx.AsyncClient(transport=httpx.MockTransport(reply))
    )
    refreshed = await client.refresh("rt-old", fallback_bundle=previous)
    assert refreshed.access_token == "at-new"
    assert refreshed.refresh_token == "rt-old"
    assert refreshed.id_token == "id-old"
    assert refreshed.account_id == "acc-keep"
    assert refreshed.plan_type == "plus"


async def test_oauth_refresh_replaces_identity_when_new_id_token_returned() -> (
    None
):
    """续期响应返回新 id_token 时应采用新令牌中的账号声明。"""
    previous = TokenBundle(
        access_token="at-old",
        refresh_token="rt-old",
        expires_at=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=5),
        id_token="id-old",
        account_id="acc-old",
        plan_type="free",
    )
    new_id_token = _jwt_with_claims("acc-new", "pro")

    def reply(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "access_token": "at-new",
                "refresh_token": "rt-new",
                "expires_in": 3600,
                "id_token": new_id_token,
            },
        )

    client = OAuthClient(
        httpx.AsyncClient(transport=httpx.MockTransport(reply))
    )
    refreshed = await client.refresh("rt-old", fallback_bundle=previous)
    assert refreshed.id_token == new_id_token
    assert refreshed.account_id == "acc-new"
    assert refreshed.plan_type == "pro"


async def test_credential_store_refresh_keeps_account_and_plan_metadata(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """CredentialStore 续期响应不含 id_token 时不得清空落库账号与租用头信息。"""
    stale = TokenBundle(
        access_token="at-stale",
        refresh_token="rt-stale",
        expires_at=dt.datetime.now(dt.UTC) - dt.timedelta(minutes=10),
        id_token="id-keep",
        account_id="acct_keep_123456",
        plan_type="team",
    )
    row = LlmProviderCredential(
        provider_id=PROVIDER_ID,
        token_enc=stale.to_cipher_text(CIPHER),
        account_label="…123456",
        plan_label="team",
        row_version=1,
    )

    class _StubOAuth:
        async def refresh(self, refresh_token: str) -> TokenBundle:
            return TokenBundle(
                access_token="at-fresh",
                refresh_token=f"{refresh_token}-2",
                expires_at=dt.datetime.now(dt.UTC) + dt.timedelta(hours=1),
            )

    @asynccontextmanager
    async def sessions() -> AsyncGenerator[Any]:
        yield object()

    async def lookup(_session: object, _provider_id: uuid.UUID) -> Any:
        return row

    monkeypatch.setattr(crud.credential, "by_provider", lookup)
    monkeypatch.setattr(crud.credential, "by_provider_for_update", lookup)
    store = CredentialStore(
        sessions=sessions,
        cipher=CIPHER,
        oauth=cast(Any, _StubOAuth()),
        cache=cast(Any, InMemoryCache()),
    )

    leased = await store.lease(PROVIDER_ID)
    stored = TokenBundle.from_cipher_text(row.token_enc, CIPHER)
    assert leased.access_token == "at-fresh"
    assert leased.account_id == "acct_keep_123456"
    assert leased.plan_type == "team"
    assert stored is not None
    assert stored.id_token == "id-keep"
    assert stored.account_id == "acct_keep_123456"
    assert stored.plan_type == "team"
    assert row.account_label == "…123456"
    assert row.plan_label == "team"


def test_standalone_embedding_endpoint_works_without_model_api_key() -> None:
    """独立配置嵌入端点与密钥时，未设置对话档密钥仍应解析出嵌入端点。"""
    settings = Settings(
        _env_file=None,  # type: ignore[call-arg]  # 理由：阻断读取宿主 .env
        postgres_host="placeholder",
        postgres_user="placeholder",
        postgres_password=SecretStr("placeholder"),
        postgres_db="placeholder",
        redis_host="placeholder",
        model_enabled=False,
        model_api_key=None,
        embedding_base_url="https://embed.example/v1",
        embedding_api_key=SecretStr("sk-embed-only"),
        embedding_model="text-embedding-3-large",
        embedding_dimensions=1024,
        edge_signing_secret=SecretStr("s" * 32),
        edge_service_key=SecretStr("k" * 32),
    )
    endpoint = settings.embedding_endpoint()
    assert endpoint is not None
    assert endpoint.base_url == "https://embed.example/v1"
    assert endpoint.api_key.get_secret_value() == "sk-embed-only"
    assert endpoint.model == "text-embedding-3-large"
    assert endpoint.dimensions == 1024


def test_embedding_endpoint_returns_none_when_both_keys_absent() -> None:
    """对话档与嵌入档均未提供密钥时仍应返回 None。"""
    settings = Settings(
        _env_file=None,  # type: ignore[call-arg]  # 理由：阻断读取宿主 .env
        postgres_host="placeholder",
        postgres_user="placeholder",
        postgres_password=SecretStr("placeholder"),
        postgres_db="placeholder",
        redis_host="placeholder",
        model_enabled=False,
        model_api_key=None,
        embedding_api_key=None,
        embedding_model="text-embedding-3-large",
        edge_signing_secret=SecretStr("s" * 32),
        edge_service_key=SecretStr("k" * 32),
    )
    assert settings.embedding_endpoint() is None


@pytest.mark.parametrize("source_dimensions", [512, 1024])
def test_provider_schema_rejects_mrl_source_lte_model_dimensions(
    source_dimensions: int,
) -> None:
    """创建供应商时 mrl_source_dimensions 小于等于嵌入模型维数应立即拒绝。"""
    with pytest.raises(ValidationError, match="Matryoshka 原始维数"):
        LlmProviderIn.model_validate(
            {
                "name": "MRL",
                "base_url": "https://embed.example/v1",
                "api_key": SecretStr("sk-test"),
                "options": {"mrl_source_dimensions": source_dimensions},
                "models": [
                    {
                        "name": "embed-1024",
                        "kind": "embedding",
                        "dimensions": 1024,
                    }
                ],
            }
        )


def test_provider_schema_accepts_mrl_source_gt_model_dimensions() -> None:
    """mrl_source_dimensions 严格大于嵌入模型维数时应校验通过。"""
    created = LlmProviderIn.model_validate(
        {
            "name": "MRL",
            "base_url": "https://embed.example/v1",
            "api_key": SecretStr("sk-test"),
            "options": {"mrl_source_dimensions": 2048},
            "models": [
                {
                    "name": "embed-1024",
                    "kind": "embedding",
                    "dimensions": 1024,
                }
            ],
        }
    )
    assert created.options == {"mrl_source_dimensions": 2048}


async def test_update_provider_rejects_mrl_source_lte_model_dimensions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """更新供应商选项或模型导致 mrl_source_dimensions <= 维数时应拒为 400。"""
    existing = LlmProvider(
        id=PROVIDER_ID,
        name="百炼",
        kind="openai_compat",
        base_url="https://embed.example/v1",
        api_key_enc=CIPHER.encrypt("sk-test"),
        api_key_hint="…test",
        is_enabled=True,
        options_json={"mrl_source_dimensions": 2048},
        models_json=[
            {"name": "embed-1024", "kind": "embedding", "dimensions": 1024}
        ],
    )

    async def lookup(_session: object, _provider_id: uuid.UUID) -> LlmProvider:
        return existing

    monkeypatch.setattr(crud.provider, "get", lookup)

    with pytest.raises(LlmProviderShapeRejected, match="Matryoshka 原始维数"):
        await provider_service.update_provider(
            cast(Any, object()),
            PROVIDER_ID,
            LlmProviderUpdateIn(options={"mrl_source_dimensions": 1024}),
            cipher=CIPHER,
            actor="tester",
        )

    with pytest.raises(LlmProviderShapeRejected, match="Matryoshka 原始维数"):
        await provider_service.update_provider(
            cast(Any, object()),
            PROVIDER_ID,
            LlmProviderUpdateIn(
                models=[
                    LlmModelIn(
                        name="embed-2048",
                        kind="embedding",
                        dimensions=2048,
                    )
                ]
            ),
            cipher=CIPHER,
            actor="tester",
        )


async def test_assign_rejects_legacy_provider_with_invalid_mrl_dimensions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """分配存量中 mrl_source_dimensions <= 维数的嵌入模型时应拒为 400。"""
    provider = LlmProvider(
        id=PROVIDER_ID,
        name="旧库行",
        kind="openai_compat",
        base_url="https://embed.example/v1",
        api_key_enc=CIPHER.encrypt("sk-test"),
        api_key_hint="…test",
        is_enabled=True,
        options_json={"mrl_source_dimensions": 1024},
        models_json=[
            {"name": "embed-1024", "kind": "embedding", "dimensions": 1024}
        ],
    )

    async def lookup(_session: object, _provider_id: uuid.UUID) -> LlmProvider:
        return provider

    monkeypatch.setattr(crud.provider, "get", lookup)

    with pytest.raises(LlmPurposeMismatch, match="Matryoshka 原始维数"):
        await assignment_service.assign(
            cast(Any, object()),
            "assistant.embedding",
            LlmAssignmentIn(provider_id=PROVIDER_ID, model_name="embed-1024"),
            actor="tester",
        )


async def test_assignment_upsert_uses_pg_on_conflict_do_update() -> None:
    """用途分配写入应使用原子 ON CONFLICT DO UPDATE，消除并发 PUT 撞主键。"""
    captured: list[Any] = []
    expected_row = LlmAssignment(
        purpose="assistant.chat",
        provider_id=PROVIDER_ID,
        model_name="qwen-plus",
        updated_by="tester",
    )

    class _FakeScalars:
        def one(self) -> LlmAssignment:
            return expected_row

    class _FakeSession:
        async def scalars(self, statement: Any) -> _FakeScalars:
            captured.append(statement)
            return _FakeScalars()

    row = await crud.assignment.upsert(
        cast(Any, _FakeSession()),
        purpose="assistant.chat",
        provider_id=PROVIDER_ID,
        model_name="qwen-plus",
        actor="tester",
    )
    assert row is expected_row
    compiled = str(captured[0].compile(dialect=postgresql.dialect())).upper()
    assert "ON CONFLICT (PURPOSE) DO UPDATE" in compiled
    assert "RETURNING" in compiled


async def test_assign_maps_concurrent_provider_delete_fk_error_to_404(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """并发删供应商导致分配触发外键冲突时应收敛为 404 而非 500。"""
    provider = LlmProvider(
        id=PROVIDER_ID,
        name="百炼",
        kind="openai_compat",
        base_url="https://chat.example/v1",
        api_key_enc=CIPHER.encrypt("sk-test"),
        api_key_hint="…test",
        is_enabled=True,
        models_json=[{"name": "qwen-plus", "kind": "chat"}],
    )

    async def lookup(_session: object, _provider_id: uuid.UUID) -> LlmProvider:
        return provider

    async def fail_upsert(*_args: object, **_kwargs: object) -> LlmAssignment:
        raise _integrity_error(provider_service.ASSIGNMENT_PROVIDER_FK)

    monkeypatch.setattr(crud.provider, "get", lookup)
    monkeypatch.setattr(crud.assignment, "upsert", fail_upsert)

    with pytest.raises(LlmProviderNotFound):
        await assignment_service.assign(
            cast(Any, object()),
            "assistant.chat",
            LlmAssignmentIn(provider_id=PROVIDER_ID, model_name="qwen-plus"),
            actor="tester",
        )


async def test_delete_provider_flushes_and_maps_fk_race_to_409(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """并发分配导致删供应商触发 RESTRICT 外键冲突时应显式 flush 并返回 409。"""
    provider = LlmProvider(
        id=PROVIDER_ID,
        name="百炼",
        kind="openai_compat",
        base_url="https://chat.example/v1",
        api_key_enc=CIPHER.encrypt("sk-test"),
        api_key_hint="…test",
        is_enabled=True,
        models_json=[],
    )

    @dataclass
    class _FakeSession:
        deleted: list[LlmProvider] = field(default_factory=list[LlmProvider])
        is_flushed: bool = False

        async def delete(self, row: LlmProvider) -> None:
            self.deleted.append(row)

        async def flush(self) -> None:
            self.is_flushed = True
            raise _integrity_error(provider_service.ASSIGNMENT_PROVIDER_FK)

    async def lookup(_session: object, _provider_id: uuid.UUID) -> LlmProvider:
        return provider

    async def zero_count(_session: object, _provider_id: uuid.UUID) -> int:
        return 0

    monkeypatch.setattr(crud.provider, "get", lookup)
    monkeypatch.setattr(crud.assignment, "count_for", zero_count)
    session = _FakeSession()

    with pytest.raises(LlmProviderInUse):
        await provider_service.delete_provider(
            cast(Any, session), PROVIDER_ID, actor="tester"
        )
    assert session.deleted == [provider]
    assert session.is_flushed is True


async def test_start_login_scopes_idempotency_endpoint_by_provider_id() -> None:
    """不同供应商共用 Idempotency-Key 发起登录时端点名须按供应商隔离。"""
    endpoints: list[str] = []

    class _FakeWrite:
        async def run_once(
            self,
            *,
            endpoint: str,
            model: type[LlmDeviceLoginStartOut],
            action: Any,
        ) -> LlmDeviceLoginStartOut:
            endpoints.append(endpoint)
            assert model is LlmDeviceLoginStartOut
            return await action()

    class _FakeLogin:
        async def start(self, provider_id: uuid.UUID) -> Any:
            return LlmDeviceLoginStartOut(
                ref=f"ref-{provider_id}",
                user_code="ABCD-1234",
                verification_uri="https://auth.openai.com/codex/device",
                interval_s=5,
                expires_in_s=600,
            )

    first = await llm_credentials.start_login(
        cast(Any, _FakeWrite()), PROVIDER_ID, cast(Any, _FakeLogin())
    )
    second = await llm_credentials.start_login(
        cast(Any, _FakeWrite()), OTHER_PROVIDER_ID, cast(Any, _FakeLogin())
    )
    assert endpoints == [
        f"start_llm_device_login:{PROVIDER_ID}",
        f"start_llm_device_login:{OTHER_PROVIDER_ID}",
    ]
    assert first.data is not None
    assert second.data is not None
    assert first.data.ref != second.data.ref

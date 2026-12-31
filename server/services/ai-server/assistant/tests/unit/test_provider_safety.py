"""验证模型供应商密钥解密校验、更新行锁保护与 FunASR 清空密钥契约。"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.enums import (
    PROVIDER_KIND_FUNASR,
    PROVIDER_KIND_MINERU,
    PROVIDER_KIND_OPENAI_COMPAT,
)
from ai_server.apps.llm_providers.errors import LlmProviderShapeRejected
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.schemas import LlmProviderUpdateIn
from ai_server.apps.llm_providers.services import provider_service
from lib.crypto import SecretCipher

CIPHER = SecretCipher("k" * 32, label="test")  # 测试主加密器
OTHER_CIPHER = SecretCipher("m" * 32, label="other")  # 不匹配的加密器


def _provider_row(
    *,
    kind: str,
    base_url: str,
    api_key_enc: str | None,
    api_key_hint: str,
    models_json: list[dict[str, Any]],
) -> LlmProvider:
    """构造带时间戳与形态信息的测试供应商行。

    Args: kind, base_url, api_key_enc, api_key_hint, models_json。
    """
    now = dt.datetime.now(dt.UTC)
    return LlmProvider(
        id=uuid.uuid4(),
        name=f"provider-{kind}",
        kind=kind,
        base_url=base_url,
        api_key_enc=api_key_enc,
        api_key_hint=api_key_hint,
        is_enabled=True,
        extra_body_json=None,
        options_json=None,
        models_json=models_json,
        notes="",
        updated_by="admin",
        created_at=now,
        updated_at=now,
    )


@pytest.mark.parametrize(
    ("kind", "base_url", "models_json"),
    [
        (
            PROVIDER_KIND_OPENAI_COMPAT,
            "https://api.example.test/v1",
            [{"name": "gpt-4o", "kind": "chat", "has_vision": True}],
        ),
        (
            PROVIDER_KIND_MINERU,
            "https://mineru.example.test",
            [{"name": "pipeline", "kind": "parser", "has_vision": False}],
        ),
        (
            PROVIDER_KIND_FUNASR,
            "ws://funasr.example.test:10095",
            [{"name": "2pass", "kind": "asr", "has_vision": False}],
        ),
    ],
    ids=["openai_compat", "mineru", "funasr"],
)
async def test_stored_api_key_rejects_undecryptable_secret_for_all_kinds(
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    base_url: str,
    models_json: list[dict[str, Any]],
) -> None:
    """验证所有含密文供应商形态在密钥无法解密时均显式报错。

    Args: monkeypatch, kind, base_url, models_json。
    """
    row = _provider_row(
        kind=kind,
        base_url=base_url,
        api_key_enc=OTHER_CIPHER.encrypt("sk-stale-secret"),
        api_key_hint="…cret",
        models_json=models_json,
    )
    monkeypatch.setattr(crud.provider, "get", AsyncMock(return_value=row))
    session = AsyncMock(spec=AsyncSession)

    with pytest.raises(
        LlmProviderShapeRejected,
        match="密钥无法解密，请重新填写 API 密钥",
    ):
        await provider_service.stored_api_key(session, row.id, cipher=CIPHER)
    session.rollback.assert_not_awaited()


async def test_stored_api_key_returns_empty_for_keyless_funasr(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未配置密钥的 FunASR 供应商读取探测凭据时返回空串并释放事务。

    Args: monkeypatch。
    """
    row = _provider_row(
        kind=PROVIDER_KIND_FUNASR,
        base_url="ws://funasr.example.test:10095",
        api_key_enc=None,
        api_key_hint="",
        models_json=[{"name": "2pass", "kind": "asr", "has_vision": False}],
    )
    monkeypatch.setattr(crud.provider, "get", AsyncMock(return_value=row))
    session = AsyncMock(spec=AsyncSession)

    stored = await provider_service.stored_api_key(
        session, row.id, cipher=CIPHER
    )
    assert stored == (
        PROVIDER_KIND_FUNASR,
        "ws://funasr.example.test:10095",
        "",
    )
    session.rollback.assert_awaited_once()


async def test_provider_crud_get_with_should_lock_emits_for_update() -> None:
    """验证供应商数据访问层在启用行锁时生成带 FOR UPDATE 的查询语句。"""
    captured: list[Any] = []
    expected = _provider_row(
        kind=PROVIDER_KIND_OPENAI_COMPAT,
        base_url="https://api.example.test/v1",
        api_key_enc=CIPHER.encrypt("sk-ok"),
        api_key_hint="…-ok",
        models_json=[],
    )

    class _FakeScalars:
        """返回预设唯一供应商行的标量视图替身。"""

        def one_or_none(self) -> LlmProvider:
            """返回预设供应商记录。"""
            return expected

    class _FakeResult:
        """包装标量视图的查询结果替身。"""

        def scalars(self) -> _FakeScalars:
            """返回标量视图替身。"""
            return _FakeScalars()

    class _FakeSession:
        """记录执行语句并返回预设结果的异步会话替身。"""

        async def get(
            self, _model: object, _provider_id: uuid.UUID
        ) -> LlmProvider:
            """返回无锁读取的预设供应商记录。Args: _model, _provider_id。"""
            return expected

        async def execute(self, statement: Any) -> _FakeResult:
            """保存待执行语句并返回结果替身。Args: statement。"""
            captured.append(statement)
            return _FakeResult()

    fake_session = cast("AsyncSession", _FakeSession())
    unlocked = await crud.provider.get(fake_session, expected.id)
    assert unlocked is expected
    assert captured == []

    got = await crud.provider.get(
        fake_session,
        expected.id,
        should_lock=True,
    )
    assert got is expected
    compiled = str(captured[0].compile(dialect=postgresql.dialect())).upper()
    assert "FOR UPDATE" in compiled


async def test_update_provider_acquires_row_lock_on_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新供应商时以行锁模式查询目标供应商记录。Args: monkeypatch。"""
    row = _provider_row(
        kind=PROVIDER_KIND_OPENAI_COMPAT,
        base_url="https://api.example.test/v1",
        api_key_enc=CIPHER.encrypt("sk-123456"),
        api_key_hint="…3456",
        models_json=[{"name": "gpt-4o", "kind": "chat", "has_vision": False}],
    )
    get_mock = AsyncMock(return_value=row)
    monkeypatch.setattr(crud.provider, "get", get_mock)
    monkeypatch.setattr(
        crud.assignment, "purposes_of", AsyncMock(return_value=[])
    )
    session = AsyncMock(spec=AsyncSession)

    updated = await provider_service.update_provider(
        session,
        row.id,
        LlmProviderUpdateIn(notes="已加锁更新"),
        cipher=CIPHER,
        actor="admin-1",
    )
    assert updated.notes == "已加锁更新"
    get_mock.assert_awaited_once_with(session, row.id, should_lock=True)


async def test_update_provider_clears_funasr_api_key_on_explicit_null(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 FunASR 显式传入 api_key=null 清空密文与尾号且省略时保留原密钥。

    Args: monkeypatch。
    """
    row = _provider_row(
        kind=PROVIDER_KIND_FUNASR,
        base_url="ws://speech.internal/recognize/",
        api_key_enc=CIPHER.encrypt("asr-secret-9999"),
        api_key_hint="…9999",
        models_json=[{"name": "2pass", "kind": "asr", "has_vision": False}],
    )
    monkeypatch.setattr(crud.provider, "get", AsyncMock(return_value=row))
    monkeypatch.setattr(
        crud.assignment, "purposes_of", AsyncMock(return_value=[])
    )
    session = AsyncMock(spec=AsyncSession)

    kept = await provider_service.update_provider(
        session,
        row.id,
        LlmProviderUpdateIn(notes="仅改备注"),
        cipher=CIPHER,
        actor="admin-1",
    )
    assert row.api_key_enc is not None
    assert kept.api_key_hint == "…9999"

    cleared = await provider_service.update_provider(
        session,
        row.id,
        LlmProviderUpdateIn.model_validate({"api_key": None}),
        cipher=CIPHER,
        actor="admin-1",
    )
    assert row.api_key_enc is None
    assert row.api_key_hint == ""
    assert cleared.api_key_hint == ""

    row.api_key_enc = CIPHER.encrypt("asr-secret-8888")
    row.api_key_hint = "…8888"
    relocated = await provider_service.update_provider(
        session,
        row.id,
        LlmProviderUpdateIn.model_validate(
            {"base_url": "ws://other.internal/asr/", "api_key": None}
        ),
        cipher=CIPHER,
        actor="admin-1",
    )
    assert row.api_key_enc is None
    assert relocated.api_key_hint == ""
    assert relocated.base_url == "ws://other.internal/asr/"


@pytest.mark.parametrize(
    ("kind", "base_url", "models_json"),
    [
        (
            PROVIDER_KIND_OPENAI_COMPAT,
            "https://api.example.test/v1",
            [{"name": "gpt-4o", "kind": "chat", "has_vision": False}],
        ),
        (
            PROVIDER_KIND_MINERU,
            "https://mineru.example.test",
            [{"name": "pipeline", "kind": "parser", "has_vision": False}],
        ),
    ],
    ids=["openai_compat", "mineru"],
)
async def test_update_provider_rejects_null_api_key_for_required_key_kinds(
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    base_url: str,
    models_json: list[dict[str, Any]],
) -> None:
    """验证必填密钥形态传入 api_key=null 时仍被拒绝且不清空原密钥。

    Args: monkeypatch, kind, base_url, models_json。
    """
    encrypted = CIPHER.encrypt("sk-keep-me-1234")
    row = _provider_row(
        kind=kind,
        base_url=base_url,
        api_key_enc=encrypted,
        api_key_hint="…1234",
        models_json=models_json,
    )
    monkeypatch.setattr(crud.provider, "get", AsyncMock(return_value=row))
    session = AsyncMock(spec=AsyncSession)

    with pytest.raises(LlmProviderShapeRejected, match="API 密钥"):
        await provider_service.update_provider(
            session,
            row.id,
            LlmProviderUpdateIn.model_validate({"api_key": None}),
            cipher=CIPHER,
            actor="admin-1",
        )
    assert row.api_key_enc == encrypted
    assert row.api_key_hint == "…1234"

"""验证登录校验与密钥读取在等待上游前释放只读事务的契约。"""

import uuid
from dataclasses import dataclass
from typing import Any, cast

import pytest

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.deps import get_login_provider
from ai_server.apps.llm_providers.enums import (
    PROVIDER_KIND_CODEX_OAUTH,
    PROVIDER_KIND_OPENAI_COMPAT,
)
from ai_server.apps.llm_providers.errors import (
    LlmProviderNotLoginBased,
)
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.services import provider_service
from lib.crypto import SecretCipher

PROVIDER = uuid.UUID("0192f0aa-0000-7000-8000-000000000004")  # 测试供应商标识
BASE_URL = "https://llm.example.test/v1"  # 测试端点地址
CIPHER = SecretCipher("k" * 32, label="test")  # 测试加密器


@dataclass
class RecordingSession:
    """记录回滚次数并清空行字段的会话替身。"""

    row: LlmProvider
    rollbacks: int = 0

    async def rollback(self) -> None:
        """累计回滚次数并模拟行对象过期。"""
        self.rollbacks += 1
        self.row.base_url = None
        self.row.api_key_enc = None


def session_over(
    monkeypatch: pytest.MonkeyPatch, row: LlmProvider
) -> RecordingSession:
    """注入返回指定供应商行的查询桩并返回记录会话。

    Args: monkeypatch, row。
    """

    async def found(_session: object, _provider_id: uuid.UUID) -> LlmProvider:
        """返回预置的供应商行。

        Args: _session, _provider_id。
        """
        return row

    monkeypatch.setattr(crud.provider, "get", found)
    return RecordingSession(row=row)


async def test_a_login_provider_check_lets_go_of_its_transaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证登录形态供应商校验通过后释放事务。

    Args: monkeypatch。
    """
    session = session_over(
        monkeypatch, LlmProvider(kind=PROVIDER_KIND_CODEX_OAUTH)
    )

    resolved = await get_login_provider(PROVIDER, cast(Any, session))

    assert resolved == PROVIDER
    assert session.rollbacks == 1


async def test_a_rejected_login_provider_leaves_the_session_alone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非登录形态供应商被拒绝时不提前回滚事务。

    Args: monkeypatch。
    """
    session = session_over(
        monkeypatch, LlmProvider(kind=PROVIDER_KIND_OPENAI_COMPAT)
    )

    with pytest.raises(LlmProviderNotLoginBased):
        await get_login_provider(PROVIDER, cast(Any, session))

    assert session.rollbacks == 0


async def test_a_stored_key_is_read_out_before_the_transaction_ends(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证读取已存密钥时在事务释放前提取出字段值。

    Args: monkeypatch。
    """
    row = LlmProvider(
        kind=PROVIDER_KIND_OPENAI_COMPAT,
        base_url=BASE_URL,
        api_key_enc=CIPHER.encrypt("sk-stored"),
    )
    session = session_over(monkeypatch, row)

    stored = await provider_service.stored_api_key(
        cast(Any, session), PROVIDER, cipher=CIPHER
    )

    assert stored == (PROVIDER_KIND_OPENAI_COMPAT, BASE_URL, "sk-stored")
    assert session.rollbacks == 1

"""验证供应商创建与重命名并发撞唯一约束时映射为冲突错误的契约。"""

import uuid
from typing import Any, cast

import pytest
from pydantic import SecretStr
from sqlalchemy.exc import IntegrityError

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.errors import LlmProviderNameTaken
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.schemas import (
    LlmProviderIn,
    LlmProviderUpdateIn,
)
from ai_server.apps.llm_providers.services import provider_service
from lib.crypto import SecretCipher

CIPHER = SecretCipher("k" * 32, label="test")  # 测试加密器
SOURCE_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000005")  # 测试供应商主键


class UniqueViolation(Exception):
    """携带约束名的模拟唯一约束异常。"""

    def __init__(self, constraint: str) -> None:
        """初始化异常并记录约束名。Args: constraint。"""
        super().__init__("duplicate key")
        self.constraint_name = constraint


class CollidingSession:
    """在 flush 时抛出指定约束完整性错误的模拟会话。"""

    def __init__(self, constraint: str) -> None:
        """初始化模拟会话并保存约束名。Args: constraint。"""
        self._constraint = constraint

    async def flush(self) -> None:
        """抛出包装了指定约束异常的完整性错误。"""
        wrapped = Exception("duplicate key")
        wrapped.__cause__ = UniqueViolation(self._constraint)
        raise IntegrityError("INSERT", {}, wrapped)


def colliding(constraint: str) -> Any:
    """构造会触发指定约束冲突的模拟会话。Args: constraint。"""
    return cast(Any, CollidingSession(constraint))


def provider_payload() -> LlmProviderIn:
    """构造用于测试的供应商创建请求体。"""
    return LlmProviderIn.model_validate(
        {
            "name": "百炼",
            "base_url": "https://endpoint/v1",
            "api_key": SecretStr("sk-x"),
        }
    )


def second_of(_session: object, row: LlmProvider) -> LlmProvider:
    """原样返回传入的供应商记录。Args: _session, row。"""
    return row


def install_provider_fakes(monkeypatch: pytest.MonkeyPatch) -> None:
    """替换供应商持久化函数以模拟并发冲突场景。Args: monkeypatch。"""

    async def by_name(*_args: object) -> None:
        """模拟按名称查无记录。Args: _args。"""
        return None  # noqa: RET501

    async def get(*_args: object, **_kwargs: object) -> LlmProvider:
        """返回预设的旧供应商记录。Args: _args, _kwargs。"""
        return LlmProvider(
            name="旧名",
            kind="openai_compatible",
            base_url="https://endpoint/v1",
            api_key_enc="cipher",
            models_json=[],
        )

    monkeypatch.setattr(crud.provider, "by_name", by_name)
    monkeypatch.setattr(crud.provider, "get", get)
    monkeypatch.setattr(crud.provider, "add", second_of)


async def test_racing_provider_names_read_as_taken_on_create(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建供应商撞名称唯一约束时抛出重名异常。Args: monkeypatch。"""
    install_provider_fakes(monkeypatch)

    with pytest.raises(LlmProviderNameTaken):
        await provider_service.create_provider(
            colliding("uq_llm_providers_name"),
            provider_payload(),
            cipher=CIPHER,
            actor="tester",
        )


async def test_racing_provider_names_read_as_taken_on_rename(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重命名供应商撞名称唯一约束时抛出重名异常。Args: monkeypatch。"""
    install_provider_fakes(monkeypatch)

    with pytest.raises(LlmProviderNameTaken):
        await provider_service.update_provider(
            colliding("uq_llm_providers_name"),
            SOURCE_ID,
            LlmProviderUpdateIn(name="新名"),
            cipher=CIPHER,
            actor="tester",
        )


async def test_another_constraint_is_not_dressed_up_as_taken(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证其他约束冲突时原样抛出完整性异常。Args: monkeypatch。"""
    install_provider_fakes(monkeypatch)

    with pytest.raises(IntegrityError):
        await provider_service.create_provider(
            colliding("ck_llm_providers_kind"),
            provider_payload(),
            cipher=CIPHER,
            actor="tester",
        )

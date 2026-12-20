"""工作流助手只使用独立分配的供应商与模型。"""

from unittest.mock import AsyncMock

import pytest
from pydantic import SecretStr

from ai_assistant.llm.ports import PURPOSE_CHAT, PURPOSE_WORKFLOW
from ai_assistant.llm.workflow import build_workflow_model
from ai_assistant.settings import Settings
from llmcore import (
    PROVIDER_KIND_CODEX_OAUTH,
    PROVIDER_KIND_OPENAI_COMPAT,
    CodexOAuthAdapter,
    ModelCatalog,
    ModelChoice,
    ModelDisabled,
    OpenAiCompatAdapter,
)
from llmcore.catalog import Assignment, ModelSpec, ProviderSpec


def _catalog(kind: str, purpose: str, *, is_enabled: bool = True):
    """构造仅含指定用途分配的模型目录缓存替身。

    Args: kind, purpose, is_enabled。
    """
    provider = ProviderSpec(
        id="vendor",
        name="验证模型供应商",
        kind=kind,
        base_url="http://model-fixture/v1",
        api_key=SecretStr("mock-model-key"),
        is_enabled=is_enabled,
        models=(ModelSpec("ordinary", "chat"), ModelSpec("analysis", "chat")),
    )
    snapshot = ModelCatalog(
        providers=(provider,),
        assignments=(Assignment(purpose, "vendor", "analysis"),),
    )
    cache = AsyncMock()
    cache.snapshot = lambda: snapshot
    return cache


@pytest.mark.parametrize(
    ("kind", "adapter_type"),
    [
        (PROVIDER_KIND_OPENAI_COMPAT, OpenAiCompatAdapter),
        (PROVIDER_KIND_CODEX_OAUTH, CodexOAuthAdapter),
    ],
)
async def test_workflow_model_selects_the_exact_assigned_chat_model(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    adapter_type: type,
) -> None:
    """验证工作流助手精确选用独立分配的对话模型。

    Args: settings, monkeypatch, kind, adapter_type。
    """
    chosen: list[str] = []

    async def build(adapter, _choice):
        """记录传入的模型名称并返回测试占位对象。

        Args: adapter, _choice。
        """
        chosen.extend(adapter.models)
        return "fixture"

    monkeypatch.setattr(adapter_type, "build", build)
    catalog = _catalog(kind, PURPOSE_WORKFLOW)
    model = build_workflow_model(settings, catalog, AsyncMock())

    assert await model.source(ModelChoice()) == "fixture"
    assert chosen == ["analysis"]
    catalog.refresh.assert_awaited_once()


@pytest.mark.parametrize(
    ("purpose", "is_enabled"),
    [(PURPOSE_CHAT, True), (PURPOSE_WORKFLOW, False)],
)
async def test_workflow_never_falls_back_to_existing_chat_assignment(
    settings: Settings,
    purpose: str,
    is_enabled: bool,
) -> None:
    """验证工作流助手未分配或被禁用时不会回退到普通对话模型。

    Args: settings, purpose, is_enabled。
    """
    catalog = _catalog(
        PROVIDER_KIND_OPENAI_COMPAT, purpose, is_enabled=is_enabled
    )
    model = build_workflow_model(settings, catalog, AsyncMock())

    with pytest.raises(ModelDisabled, match="模型管理 → 工作流助手"):
        await model.source(ModelChoice())

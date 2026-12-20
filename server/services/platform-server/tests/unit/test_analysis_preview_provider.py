"""验证公式预览显式选择轻量提供者能力且不回退常规加载。"""

from contextlib import AbstractAsyncContextManager

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import analysis_provider
from platform_server.apps.dataset.services.analysis_provider import (
    AnalysisProvider,
    AnalysisUnavailable,
    LoadedModels,
)
from platform_server.apps.dataset.services.sessions import Sessions


class UnusedSessions:
    """禁止访问数据库的会话替身。"""

    def session(self) -> AbstractAsyncContextManager[AsyncSession]:
        """拒绝打开数据库会话。"""
        raise AssertionError("不应访问数据库")


class RegularProvider(AnalysisProvider):
    """仅支持常规模型加载的分析提供者替身。"""

    @property
    def code(self) -> str:
        """返回提供者编码。"""
        return "regular"

    async def load(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """返回常规加载不可用结果。Args: sessions, codes。"""
        del sessions
        return dict.fromkeys(
            codes, AnalysisUnavailable(reason="常规加载的结果")
        )


class FailingPreviewProvider(RegularProvider):
    """模拟预览加载失败的分析提供者替身。"""

    async def load_preview(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """模拟预览加载抛出异常。Args: sessions, codes。"""
        del sessions, codes
        raise RuntimeError("内部基础设施详情")


@pytest.fixture(autouse=True)
def isolated_providers(monkeypatch: pytest.MonkeyPatch) -> None:
    """隔离每个用例的提供者注册表。Args: monkeypatch。"""
    monkeypatch.setattr(analysis_provider, "_PROVIDERS", {})


async def test_provider_without_preview_support_returns_unavailable() -> None:
    """验证不支持预览的提供者返回预览不可用结果。"""
    analysis_provider.register_provider(RegularProvider())
    codes = frozenset({"model"})
    preview = await analysis_provider.load_preview_models(
        UnusedSessions(), codes
    )
    regular = await analysis_provider.load_models(UnusedSessions(), codes)
    assert preview == {
        "model": AnalysisUnavailable(reason="这个模型暂不支持公式预览")
    }
    assert regular == {"model": AnalysisUnavailable(reason="常规加载的结果")}


async def test_preview_failure_has_a_public_unavailable_reason() -> None:
    """验证预览加载失败时对外返回脱敏不可用原因。"""
    analysis_provider.register_provider(FailingPreviewProvider())
    loaded = await analysis_provider.load_preview_models(
        UnusedSessions(), frozenset({"model"})
    )
    assert loaded == {"model": AnalysisUnavailable(reason="模型暂时不可用")}


async def test_preview_without_model_references_does_not_load_a_provider() -> (
    None
):
    """验证无模型引用时不调用预览提供者。"""
    analysis_provider.register_provider(FailingPreviewProvider())
    assert (
        await analysis_provider.load_preview_models(
            UnusedSessions(), frozenset()
        )
        == {}
    )

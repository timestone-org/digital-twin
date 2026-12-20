"""提供分析模型提供者的注册与批量加载抽象。"""

from abc import ABC, abstractmethod
from collections.abc import Mapping

from lib.logging import get_logger
from platform_server.apps.dataset.formula import (
    AnalysisModel,
    AnalysisUnavailable,
    FormulaError,
    PredictArg,
)

__all__ = [
    "AnalysisModel",
    "AnalysisProvider",
    "AnalysisUnavailable",
    "FormulaError",
    "LoadedModels",
    "PredictArg",
    "load_models",
    "load_preview_models",
    "register_provider",
    "registered_providers",
]
from platform_server.apps.dataset.services.sessions import Sessions

_logger = get_logger("platform.dataset.analysis")

type LoadedModels = Mapping[str, AnalysisModel | AnalysisUnavailable]


class AnalysisProvider(ABC):
    """定义按标识批量加载分析模型的提供者契约。"""

    @property
    @abstractmethod
    def code(self) -> str:
        """获取提供者唯一标识。"""

    @abstractmethod
    async def load(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """批量加载可供求值使用的分析模型。

        Args: sessions, codes。
        """

    async def load_preview(
        self, sessions: Sessions, codes: frozenset[str]
    ) -> LoadedModels:
        """批量加载用于公式预览的分析模型。

        Args: sessions, codes。
        """
        del sessions
        unavailable = AnalysisUnavailable(reason="这个模型暂不支持公式预览")
        return dict.fromkeys(codes, unavailable)


_PROVIDERS: dict[str, AnalysisProvider] = {}  # 已登记的分析模型提供者


def register_provider(provider: AnalysisProvider) -> None:
    """登记或覆盖指定的分析模型提供者。

    Args: provider。
    """
    _PROVIDERS[provider.code] = provider


def registered_providers() -> tuple[str, ...]:
    """获取已登记提供者标识的有序列表。"""
    return tuple(sorted(_PROVIDERS))


async def load_models(
    sessions: Sessions, codes: frozenset[str]
) -> dict[str, AnalysisModel | AnalysisUnavailable]:
    """通过全部已登记提供者加载指定分析模型。

    Args: sessions, codes。
    """
    return await _load_all(sessions, codes, is_preview=False)


async def load_preview_models(
    sessions: Sessions, codes: frozenset[str]
) -> dict[str, AnalysisModel | AnalysisUnavailable]:
    """通过已登记提供者加载支持预览的分析模型。

    Args: sessions, codes。
    """
    return await _load_all(sessions, codes, is_preview=True)


async def _load_all(
    sessions: Sessions, codes: frozenset[str], *, is_preview: bool
) -> dict[str, AnalysisModel | AnalysisUnavailable]:
    """汇聚全部提供者对目标标识的加载结果。

    Args: sessions, codes, is_preview。
    """
    loaded: dict[str, AnalysisModel | AnalysisUnavailable] = {}
    if not codes:
        return loaded
    for provider in _PROVIDERS.values():
        loaded.update(
            await _load_one(provider, sessions, codes, is_preview=is_preview)
        )
    return loaded


async def _load_one(
    provider: AnalysisProvider,
    sessions: Sessions,
    codes: frozenset[str],
    *,
    is_preview: bool,
) -> LoadedModels:
    """调用单个提供者加载模型并隔离异常。

    Args: provider, sessions, codes, is_preview。
    """
    try:
        if is_preview:
            return await provider.load_preview(sessions, codes)
        return await provider.load(sessions, codes)
    except Exception as error:
        _logger.error(
            "analysis_provider_failed",
            "分析模型装不出来",
            provider=provider.code,
            error=error,
        )
        unavailable = AnalysisUnavailable(reason="模型暂时不可用")
        return dict.fromkeys(codes, unavailable)

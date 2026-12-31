"""模型注册表，按档位与用途管理并解析可用的对话模型。"""

from collections.abc import Collection

from langchain_core.language_models import BaseChatModel

from ai_assistant.llm.adapters import AdapterDeps, build_adapters
from ai_assistant.llm.errors import ModelDisabled, ModelRejected
from ai_assistant.llm.ports import (
    CODEX_EFFORTS,
    DEFAULT_PROFILE,
    PURPOSE_CHAT,
    ModelAdapter,
    ModelChoice,
    ModelKind,
    ModelProfile,
)
from llmcore import EMPTY_CATALOG, CodexOAuthAdapter, ModelCatalog, effort_of


class ModelRegistry:
    """维护并按档位名解析模型适配器的注册表。"""

    def __init__(self, deps: AdapterDeps) -> None:
        """初始化模型注册表。

        Args: deps。
        """
        self._deps = deps
        self._built: tuple[str, tuple[ModelAdapter, ...]] | None = None

    async def refresh(self) -> None:
        """刷新模型目录快照。"""
        if self._deps.catalog is not None:
            await self._deps.catalog.refresh()

    def adapters(self) -> tuple[ModelAdapter, ...]:
        """返回当前可用模型适配器列表。"""
        catalog = self._catalog()
        if self._built is None or self._built[0] != catalog.version:
            self._built = (catalog.version, build_adapters(self._deps))
        return self._built[1]

    def profiles(self) -> tuple[ModelProfile, ...]:
        """返回支持对话的模型档位信息列表。"""
        return tuple(
            one.profile() for one in self.adapters() if one.supports("chat")
        )

    def login_refs(self) -> tuple[str, ...]:
        """返回需要登录的供应商档位名列表。"""
        return tuple(one.id for one in self.adapters() if _is_login_based(one))

    def default_id(self, *, ready_ids: Collection[str] | None = None) -> str:
        """返回默认对话模型档位名。

        Args: ready_ids。
        """
        listed = [one.id for one in self.profiles()]
        usable = [
            one for one in listed if ready_ids is None or one in ready_ids
        ]
        chosen = usable or listed
        assigned = self._assigned_chat_id()
        if assigned is not None and assigned in chosen:
            return assigned
        by_id = {one.id: one for one in self.adapters()}
        flat_rate = next(
            (one for one in chosen if _is_login_based(by_id[one])), None
        )
        if flat_rate is not None:
            return flat_rate
        return chosen[0] if chosen else DEFAULT_PROFILE

    def is_codex(self, profile_id: str) -> bool:
        """判断指定档位名是否对应订阅账号形态。

        Args: profile_id。
        """
        return _is_login_based(self._adapter_of(profile_id))

    def default_effort_of(self, profile_id: str, fallback: str) -> str:
        """返回指定档位的默认推理档位，未配置时使用回退值。

        Args: profile_id, fallback。
        """
        adapter = self._adapter_of(profile_id)
        if not isinstance(adapter, CodexOAuthAdapter):
            return fallback
        provider = self._catalog().provider(adapter.id)
        configured = (
            effort_of(provider.options, CODEX_EFFORTS)
            if provider is not None
            else None
        )
        return configured or fallback

    def supports(self, profile_id: str, kind: ModelKind) -> bool:
        """判断指定档位是否支持给定用途。

        Args: profile_id, kind。
        """
        adapter = self._adapter_of(profile_id)
        return adapter is not None and adapter.supports(kind)

    async def resolve(self, choice: ModelChoice) -> BaseChatModel:
        """按模型选择解析对应的对话模型实例。

        Args: choice。
        """
        await self.refresh()
        adapter = self._adapter_of(choice.profile)
        if adapter is None or not adapter.supports("chat"):
            raise ModelDisabled("本部署没有接模型")
        if not adapter.supports(choice.kind):
            raise ModelRejected(_refusal(adapter.profile().label, choice.kind))
        return await adapter.build(choice)

    def _adapter_of(self, profile_id: str) -> ModelAdapter | None:
        """按档位名查找适配器，未命中时回退至首项。

        Args: profile_id。
        """
        listed = self.adapters()
        for one in listed:
            if one.id == profile_id:
                return one
        return listed[0] if listed else None

    def _catalog(self) -> ModelCatalog:
        """返回当前模型目录快照。"""
        source = self._deps.catalog
        return EMPTY_CATALOG if source is None else source.snapshot()

    def _assigned_chat_id(self) -> str | None:
        """返回目录中对话用途所指向的供应商 ID。"""
        assigned = self._catalog().assigned(PURPOSE_CHAT)
        return None if assigned is None else assigned.provider_id


def _is_login_based(adapter: ModelAdapter | None) -> bool:
    """判断适配器是否属于需登录形态。

    Args: adapter。
    """
    return isinstance(adapter, CodexOAuthAdapter)


_REFUSAL_HINTS: dict[str, str] = {  # 用途不支持时的提示文案映射
    "vision": "换到一路登记了接图模型的供应商，或者这一轮别截图",
}


def _refusal(label: str, kind: ModelKind) -> str:
    """构造不支持指定用途时的提示文案。

    Args: label, kind。
    """
    hint = _REFUSAL_HINTS.get(kind, "换一路模型，或者这一轮别用这一档")
    told = "不接图" if kind == "vision" else f"不吃 {kind} 这一档"
    return f"「{label}」这一路{told}；{hint}"

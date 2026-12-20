"""提供部署可用模型配置列表及默认模型选择的查询能力。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from ai_assistant.apps.chat.schemas.capability import ModelProfileOut
from ai_assistant.llm import ModelRegistry


class LoginState(Protocol):
    """表示模型登录状态查询结果协议。"""

    @property
    def is_connected(self) -> bool:
        """返回当前模型提供方是否已登录可用。"""
        ...


class LoginProbe(Protocol):
    """定义查询模型提供方登录状态的探针协议。"""

    async def status(self, provider: str) -> LoginState:
        """查询指定提供方的登录状态。

        Args: provider。
        """
        ...


@dataclass(frozen=True)
class ModelDefaults:
    """表示新会话默认采用的模型配置与推理档位。"""

    profile: str
    effort: str | None


async def profiles_of(
    models: ModelRegistry, credentials: LoginProbe | None
) -> list[ModelProfileOut]:
    """查询所有模型配置及其当前可用状态。

    Args: models, credentials（登录态探针）。
    """
    await models.refresh()
    login = models.login_refs()
    connected = await _connected(models, credentials)
    return [
        ModelProfileOut(
            id=one.id,
            label=one.label,
            is_ready=(one.id in connected if one.id in login else one.is_ready),
            has_vision=one.has_vision,
            models=list(one.models),
            efforts=list(one.efforts),
        )
        for one in models.profiles()
    ]


def default_id_of(
    models: ModelRegistry, profiles: Sequence[ModelProfileOut]
) -> str:
    """从模型配置列表中确定默认模型配置标识。

    Args: models, profiles。
    """
    ready = [one.id for one in profiles if one.is_ready]
    return models.default_id(ready_ids=ready)


async def defaults_of(
    models: ModelRegistry, credentials: LoginProbe | None, *, effort: str
) -> ModelDefaults:
    """计算新会话的默认模型配置与推理档位。

    Args: models, credentials, effort。
    """
    listed = await profiles_of(models, credentials)
    chosen = default_id_of(models, listed)
    found = next((one for one in listed if one.id == chosen), None)
    has_effort = found is not None and len(found.efforts) > 0
    resolved_effort = models.default_effort_of(chosen, effort)
    return ModelDefaults(
        profile=chosen, effort=resolved_effort if has_effort else None
    )


async def _connected(
    models: ModelRegistry, credentials: LoginProbe | None
) -> frozenset[str]:
    """返回需登录模型中当前已处于已登录状态的标识集合。

    Args: models, credentials。
    """
    if credentials is None:
        return frozenset()
    found = [
        one
        for one in models.login_refs()
        if (await credentials.status(one)).is_connected
    ]
    return frozenset(found)

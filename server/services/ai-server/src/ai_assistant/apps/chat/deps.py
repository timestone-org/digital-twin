"""提供会话业务模块的依赖注入与写上下文。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request
from pydantic import BaseModel

from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.services import model_profiles
from ai_assistant.apps.chat.services.advance_service import (
    AdvanceDeps,
    deps_of,
)
from ai_assistant.apps.chat.services.model_profiles import ModelDefaults
from ai_assistant.container import Container
from ai_assistant.deps import (
    get_container,
    get_idempotency_key,
    require,
)
from ai_assistant.upstream import caller_headers
from lib.auth import CallerContext
from lib.idempotency import IdempotencyStore


@dataclass(frozen=True)
class WriteContext:
    """封装写请求所需的幂等存储、幂等键与调用者身份。"""

    idempotency: IdempotencyStore
    idempotency_key: str | None
    caller: CallerContext

    async def run_once[ResultT: BaseModel](
        self,
        *,
        endpoint: str,
        model: type[ResultT],
        action: Callable[[], Awaitable[ResultT]],
    ) -> ResultT:
        """按幂等键执行一次动作，重复请求返回首次结果。

        Args: endpoint, model, action。
        """
        return await self.idempotency.run_once(
            endpoint=endpoint,
            key=self.idempotency_key,
            caller=self.caller.user_id,
            model=model,
            action=action,
        )


def get_write_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(ASSISTANT_USE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteContext:
    """构造写操作所需的上下文对象。

    Args: container, caller, idempotency_key。
    """
    return WriteContext(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
    )


async def get_advance_deps(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(ASSISTANT_USE))],
) -> AdvanceDeps:
    """构造推进回合所需的依赖集合。

    Args: request, container, caller。
    """
    await container.mcp.refresh()
    return deps_of(
        container, caller_headers(request.headers), codes=caller.permissions
    )


async def get_known_profiles(
    container: Annotated[Container, Depends(get_container)],
) -> tuple[str, ...]:
    """获取当前已注册的模型档位标识列表。

    Args: container。
    """
    await container.models.refresh()
    return tuple(one.id for one in container.models.profiles())


async def get_model_defaults(
    container: Annotated[Container, Depends(get_container)],
) -> ModelDefaults:
    """获取新会话默认的模型档位与推理等级。

    Args: container。
    """
    return await model_profiles.defaults_of(
        container.models,
        container.logins,
        effort=container.settings.codex_reasoning_effort,
    )

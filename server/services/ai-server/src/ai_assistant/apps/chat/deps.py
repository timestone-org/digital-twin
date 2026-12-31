"""提供会话业务模块的依赖注入与写门控。"""

from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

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
    get_session,
    require,
)
from ai_assistant.upstream import caller_headers
from lib.auth import CallerContext
from lib.web.write_gate import WriteGate

REQUIRE_USE = require(ASSISTANT_USE)  # 助手基础使用权限校验依赖

ModelDefaultsLoader = Callable[[], Awaitable[ModelDefaults]]


def get_write_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(REQUIRE_USE)],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """构造写操作所需的幂等与事务提交门控。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


async def get_advance_deps(
    request: Request,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(REQUIRE_USE)],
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


def get_model_defaults(
    container: Annotated[Container, Depends(get_container)],
) -> ModelDefaultsLoader:
    """构造按需获取新会话默认模型档位与推理等级的加载器。

    Args: container。
    """

    async def load() -> ModelDefaults:
        """获取新会话默认的模型档位与推理等级。"""
        return await model_profiles.defaults_of(
            container.models,
            container.logins,
            effort=container.settings.codex_reasoning_effort,
        )

    return load

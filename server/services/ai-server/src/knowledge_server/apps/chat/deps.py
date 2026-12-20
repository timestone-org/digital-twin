"""提供对话业务面的请求级依赖装配。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends
from pydantic import BaseModel

from knowledge_server.apps.chat.services.advance_service import (
    AdvanceDeps,
    deps_of,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.container import Container
from knowledge_server.deps import get_container, get_idempotency_key, require
from lib.auth import CallerContext
from lib.idempotency import IdempotencyStore


@dataclass(frozen=True)
class WriteContext:
    """封装写请求所需的幂等与调用者上下文。"""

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
        """按幂等键执行一次写操作，重复请求直接复用首次结果。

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
    caller: Annotated[CallerContext, Depends(require(KNOWLEDGE_USE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteContext:
    """装配对话写操作所需的幂等与鉴权上下文。

    Args: container, caller, idempotency_key。
    """
    return WriteContext(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
    )


async def get_advance_deps(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require(KNOWLEDGE_USE))],
) -> AdvanceDeps:
    """刷新可用模型目录并装配推进对话回合所需的依赖。

    Args: container, caller。
    """
    await container.catalog.refresh()
    return deps_of(container, caller)

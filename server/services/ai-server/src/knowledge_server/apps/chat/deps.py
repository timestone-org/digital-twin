"""提供对话业务面的请求级依赖装配。"""

from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.services.advance_service import (
    AdvanceDeps,
    deps_of,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.container import Container
from knowledge_server.deps import (
    get_container,
    get_idempotency_key,
    get_session,
    require,
)
from lib.auth import CallerContext
from lib.web.write_gate import WriteGate

REQUIRE_USE = require(KNOWLEDGE_USE)  # 知识库对话使用权限校验依赖


def get_write_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(REQUIRE_USE)],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """装配对话写操作所需的幂等与事务提交门控。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


async def get_advance_deps(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(REQUIRE_USE)],
) -> AdvanceDeps:
    """刷新可用模型目录并装配推进对话回合所需的依赖。

    Args: container, caller。
    """
    await container.catalog.refresh()
    return deps_of(container, caller)

"""建模功能的依赖注入定义。"""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.stream import StreamGroup
from platform_server.apps.hvac.services.ac_workflow_samples import AC_VIEW
from platform_server.apps.modeling.catalog import (
    MODELING_MANAGE,
    MODELING_PUBLISH,
    MODELING_RUN,
)
from platform_server.apps.modeling.command_deps import build_command_gate
from platform_server.apps.modeling.services import Actor, RunContext
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)
from platform_server.apps.modeling.services.open_model_service import (
    OpenModelDeps,
)
from platform_server.apps.modeling.services.sessions import Sessions
from platform_server.apps.modeling.services.workflow_publication import (
    PublicationContext,
)
from platform_server.container import Container
from platform_server.deps import (
    WriteGate,
    get_container,
    get_idempotency_key,
    get_object_store,
    get_session,
    require,
)

__all__ = [
    "OpenModelDeps",
    "WriteGate",
    "get_container",
    "get_durable_manage_context",
    "get_idempotency_key",
    "get_instance_write_context",
    "get_manage_context",
    "get_modeling_sessions",
    "get_object_store",
    "get_open_model_deps",
    "get_publish_context",
    "get_run_context",
    "get_session",
    "require",
    "require_modeling_manage",
    "require_modeling_publish",
    "require_modeling_run",
]

require_modeling_manage = require(MODELING_MANAGE)  # 工作流与模板管理权限依赖
require_modeling_run = require(MODELING_RUN)  # 训练与实例配置权限依赖
require_modeling_publish = require(MODELING_PUBLISH)  # 模型发布与部署权限依赖


def get_modeling_sessions(
    container: Annotated[Container, Depends(get_container)],
) -> Sessions:
    """提供用于独立短事务的会话工厂。Args: container。"""
    return container.database


def get_open_model_deps(
    container: Annotated[Container, Depends(get_container)],
    sessions: Annotated[Sessions, Depends(get_modeling_sessions)],
) -> OpenModelDeps:
    """提供对外推理接口所需的依赖集合。Args: container, sessions。"""
    return OpenModelDeps(
        cache=container.cache,
        sessions=sessions,
        store=container.object_store,
        inference=container.model_inference,
    )


def get_run_publication_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require_modeling_publish)],
    sessions: Annotated[Sessions, Depends(get_modeling_sessions)],
    store: Annotated[ObjectStore, Depends(get_object_store)],
) -> PublicationContext:
    """提供运行结果发布所需的上下文。

    Args: container, caller, sessions, store。
    """
    return PublicationContext(
        sessions=sessions,
        store=store,
        actor=Actor(user_id=str(caller.user_id), name=caller.username),
        inference=container.model_inference,
    )


def get_manage_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require_modeling_manage)],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
) -> WriteGate:
    """提供工作流管理操作的写上下文。

    Args: container, caller, idempotency_key, session。
    """
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
        receipt_session=session,
    )


async def get_durable_manage_context(
    request: Request,
    response: Response,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require_modeling_manage)],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
    sessions: Annotated[Sessions, Depends(get_modeling_sessions)],
) -> DurableModelingGate:
    """提供工作流管理的持久命令上下文。

    Args: request, response, container, caller, idempotency_key, session,
        sessions。
    """
    return await build_command_gate(
        request,
        response,
        container,
        caller,
        idempotency_key,
        session,
        sessions,
    )


async def get_instance_write_context(
    request: Request,
    response: Response,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require_modeling_run)],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
    sessions: Annotated[Sessions, Depends(get_modeling_sessions)],
) -> DurableModelingGate:
    """提供实例写入操作的持久命令上下文。

    Args: request, response, container, caller, idempotency_key, session,
        sessions。
    """
    return await build_command_gate(
        request,
        response,
        container,
        caller,
        idempotency_key,
        session,
        sessions,
    )


async def get_publish_context(
    request: Request,
    response: Response,
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require_modeling_publish)],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
    session: Annotated[AsyncSession, Depends(get_session)],
    sessions: Annotated[Sessions, Depends(get_modeling_sessions)],
) -> DurableModelingGate:
    """提供发布与绑定操作的持久命令上下文。

    Args: request, response, container, caller, idempotency_key, session,
        sessions。
    """
    return await build_command_gate(
        request,
        response,
        container,
        caller,
        idempotency_key,
        session,
        sessions,
    )


def get_run_context(
    container: Annotated[Container, Depends(get_container)],
    caller: Annotated[CallerContext, Depends(require_modeling_run)],
) -> RunContext:
    """提供发起或取消运行所需的上下文。Args: container, caller。"""
    settings = container.settings
    return RunContext(
        actor=Actor(user_id=str(caller.user_id), name=caller.username),
        stream=container.stream,
        target=StreamGroup(
            stream=settings.modeling_stream,
            group=settings.modeling_group,
            consumer=settings.app_instance,
        ),
        now=datetime.now(UTC),
        can_publish=MODELING_PUBLISH in caller.permissions,
        can_read_hvac=AC_VIEW in caller.permissions,
    )

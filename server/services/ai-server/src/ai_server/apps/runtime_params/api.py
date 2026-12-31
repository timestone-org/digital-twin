"""提供知识库与助手运行参数管理接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant import deps as assistant_deps
from ai_assistant.container import Container as AssistantContainer
from ai_assistant.settings import Settings as Assistant
from ai_server.apps.runtime_params import services
from ai_server.apps.runtime_params.schemas import Changes, Item
from knowledge_server import deps as knowledge_deps
from knowledge_server.apps.knowledge.services.sync_service import Sessions
from knowledge_server.container import Container as KnowledgeContainer
from knowledge_server.llm_purposes import PURPOSE_EMBEDDING
from knowledge_server.settings import Settings as Knowledge
from lib.auth import CallerContext
from lib.errors import FieldError, ValidationFailed
from lib.web import ApiResponse, ok

knowledge_router = APIRouter(
    prefix="/api/v1/knowledge/runtime-params", tags=["runtime-params"]
)
KnowledgeSession = Annotated[AsyncSession, Depends(knowledge_deps.get_session)]
KnowledgeSessions = Annotated[
    Sessions, Depends(knowledge_deps.get_sync_sessions)
]
KnowledgeActor = Annotated[
    CallerContext, Depends(knowledge_deps.require("knowledge:manage"))
]
KnowledgeContainerDep = Annotated[
    KnowledgeContainer, Depends(knowledge_deps.get_container)
]


def knowledge_defaults(
    request: Request,
    container: KnowledgeContainerDep,
) -> Knowledge:
    """获取知识库运行参数默认值。Args: request, container。"""
    defaults = getattr(request.app.state, "knowledge_defaults", None)
    return defaults if isinstance(defaults, Knowledge) else container.settings


KnowledgeDefaults = Annotated[Knowledge, Depends(knowledge_defaults)]


async def check_assignment(
    container: KnowledgeContainer, target: object
) -> None:
    """校验目标嵌入维数与已分配模型是否一致。Args: container, target。"""
    catalog = await container.catalog.confirm_current()
    assigned = catalog.resolve(PURPOSE_EMBEDDING)
    if (
        assigned
        and assigned.model.dimensions
        and assigned.model.dimensions != target
    ):
        message = f"请匹配已分配的 {assigned.model.dimensions} 维嵌入模型。"
        raise ValidationFailed(
            message,
            details=(
                FieldError(
                    field="values.embedding_dimensions",
                    code="runtime_param_model_dimension_mismatch",
                    message=message,
                ),
            ),
        )


@knowledge_router.get("")
async def read_knowledge_params(
    session: KnowledgeSession,
    defaults: KnowledgeDefaults,
    _actor: KnowledgeActor,
) -> ApiResponse[list[Item]]:
    """读取知识库运行参数列表。Args: session, defaults, _actor。"""
    return ok(await services.read(session, defaults))


@knowledge_router.put("/knowledge")
async def write_knowledge_params(
    sessions: KnowledgeSessions,
    defaults: KnowledgeDefaults,
    actor: KnowledgeActor,
    payload: Changes,
    container: KnowledgeContainerDep,
) -> ApiResponse[list[Item]]:
    """更新知识库运行参数配置。

    Args: sessions, defaults, actor, payload, container。
    """
    services.validate_changes(defaults, payload)
    if "embedding_dimensions" in payload.values:
        await check_assignment(
            container, payload.values["embedding_dimensions"]
        )
    async with sessions() as session:
        items = await services.update(
            session, defaults, actor, payload, is_validated=True
        )
    return ok(items)


@knowledge_router.post("/knowledge:reset")
async def reset_knowledge_params(
    sessions: KnowledgeSessions,
    defaults: KnowledgeDefaults,
    actor: KnowledgeActor,
    container: KnowledgeContainerDep,
) -> ApiResponse[list[Item]]:
    """恢复知识库运行参数默认。Args: sessions, defaults, actor, container。"""
    async with sessions() as session:
        has_dim = await services.has_knowledge_dimension_override(session)
    if has_dim:
        await check_assignment(container, defaults.embedding_dimensions)
    async with sessions() as session:
        items = await services.update(
            session, defaults, actor, None, allow_dimension_reset=has_dim
        )
    return ok(items)


assistant_router = APIRouter(
    prefix="/api/v1/assistant/runtime-params", tags=["runtime-params"]
)
AssistantSession = Annotated[AsyncSession, Depends(assistant_deps.get_session)]
AssistantActor = Annotated[
    CallerContext, Depends(assistant_deps.require("assistant:manage"))
]


def assistant_defaults(
    request: Request,
    container: Annotated[
        AssistantContainer, Depends(assistant_deps.get_container)
    ],
) -> Assistant:
    """获取助手运行参数默认值。Args: request, container。"""
    defaults = getattr(request.app.state, "assistant_defaults", None)
    return defaults if isinstance(defaults, Assistant) else container.settings


AssistantDefaults = Annotated[Assistant, Depends(assistant_defaults)]


@assistant_router.get("")
async def read_assistant_params(
    session: AssistantSession,
    defaults: AssistantDefaults,
    _actor: AssistantActor,
) -> ApiResponse[list[Item]]:
    """读取助手运行参数列表。Args: session, defaults, _actor。"""
    return ok(await services.read(session, defaults))


@assistant_router.put("/assistant")
async def write_assistant_params(
    session: AssistantSession,
    defaults: AssistantDefaults,
    actor: AssistantActor,
    payload: Changes,
) -> ApiResponse[list[Item]]:
    """更新助手运行参数配置。Args: session, defaults, actor, payload。"""
    return ok(await services.update(session, defaults, actor, payload))


@assistant_router.post("/assistant:reset")
async def reset_assistant_params(
    session: AssistantSession,
    defaults: AssistantDefaults,
    actor: AssistantActor,
) -> ApiResponse[list[Item]]:
    """恢复助手运行参数默认。Args: session, defaults, actor。"""
    return ok(await services.update(session, defaults, actor, None))

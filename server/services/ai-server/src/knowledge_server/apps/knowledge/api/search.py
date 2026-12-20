"""提供知识库检索与问答接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge.schemas import (
    AskIn,
    AskOut,
    SearchIn,
    SearchOut,
)
from knowledge_server.apps.knowledge.services import search_service
from knowledge_server.apps.knowledge.services.assembly import (
    lanes_of,
    strategies,
)
from knowledge_server.apps.knowledge.services.retrieval import (
    RetrievalStrategy,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.container import Container
from knowledge_server.deps import get_container, get_session, require
from knowledge_server.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

router = APIRouter(prefix=f"{API_PREFIX}/knowledge-bases", tags=["search"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ContainerDep = Annotated[Container, Depends(get_container)]
UseDep = Annotated[CallerContext, Depends(require(KNOWLEDGE_USE))]


@router.post(
    "/{base_id}:search",
    response_model=ApiResponse[SearchOut],
    summary="在一个知识库里检索",
)
async def search(
    session: SessionDep,
    container: ContainerDep,
    _viewer: UseDep,
    base_id: uuid.UUID,
    body: SearchIn,
) -> ApiResponse[SearchOut]:
    """按检索策略召回相关内容及引用出处。

    Args: session, container, _viewer, base_id, body。
    """
    await container.catalog.refresh()
    return ok(
        await search_service.search(session, _lanes(container), base_id, body)
    )


@router.post(
    "/{base_id}:ask",
    response_model=ApiResponse[AskOut],
    summary="对着一个知识库提问",
)
async def ask(
    session: SessionDep,
    container: ContainerDep,
    _viewer: UseDep,
    base_id: uuid.UUID,
    body: AskIn,
) -> ApiResponse[AskOut]:
    """基于知识库内容执行检索并生成带引用的答案。

    Args: session, container, _viewer, base_id, body。
    """
    await container.catalog.refresh()
    return ok(
        await search_service.ask(session, _lanes(container), base_id, body)
    )


def _lanes(container: Container) -> tuple[RetrievalStrategy, ...]:
    """获取当前可用的检索策略列表。

    Args: container。
    """
    return strategies(lanes_of(container))

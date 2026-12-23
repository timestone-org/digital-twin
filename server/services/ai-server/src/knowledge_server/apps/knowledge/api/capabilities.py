"""提供知识库能力探测接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends

from knowledge_server.apps.knowledge.schemas import CapabilityOut
from knowledge_server.apps.knowledge.services import (
    Installed,
    ModelLanes,
    capability_of,
)
from knowledge_server.apps.knowledge.services.assembly import (
    lanes_of,
    strategies,
)
from knowledge_server.catalog import KNOWLEDGE_USE
from knowledge_server.container import Container
from knowledge_server.deps import get_container, require
from knowledge_server.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

router = APIRouter(prefix=f"{API_PREFIX}/capabilities", tags=["capability"])

ContainerDep = Annotated[Container, Depends(get_container)]
UseDep = Annotated[CallerContext, Depends(require(KNOWLEDGE_USE))]


@router.get("", response_model=ApiResponse[CapabilityOut], summary="知识库能力")
async def read_capabilities(
    container: ContainerDep, _caller: UseDep
) -> ApiResponse[CapabilityOut]:
    """查询当前知识库的模型与能力配置状态。

    Args: container, _caller。
    """
    await container.catalog.refresh()
    return ok(_capability_of(container))


def _capability_of(container: Container) -> CapabilityOut:
    """构造当前运行状态对应的能力描述对象。

    Args: container。
    """
    lanes = strategies(lanes_of(container))
    return capability_of(
        container.settings,
        container.schema.vector_dimensions,
        Installed(
            sources=container.sources,
            strategies=lanes,
            external_parsers=container.external_parsers(),
        ),
        ModelLanes(
            is_embedding_enabled=container.embedder.can_embed,
            is_model_enabled=container.answerer.can_answer,
            embedding_dimensions=container.embedder.dimensions,
            is_rerank_enabled=container.reranker.can_rerank,
            is_rerank_failing=container.reranker.is_failing,
            rerank_model=container.reranker.model or "",
            is_asr_enabled=container.asr_config() is not None,
        ),
        supported_dimensions=container.schema.supported_dimensions,
        max_dimensions=container.schema.max_dimensions,
    )

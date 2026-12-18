"""智能搜索（采集点位语义索引）的嵌入状态查询与手动向量重建。"""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, status

from lib.auth import CallerContext
from lib.logging import bind_log_context, current_traceparent
from lib.web import ApiResponse, ok
from platform_server.ai_client import AiClient
from platform_server.apps.collect.catalog import LLM_MANAGE, LLM_VIEW
from platform_server.apps.collect.schemas.point_search import (
    PointEmbeddingRebuildIn,
    PointEmbeddingStatusOut,
)
from platform_server.apps.collect.services import (
    point_embedding_state as state_service,
)
from platform_server.apps.collect.services.point_embedding import PointSessions
from platform_server.container import Container
from platform_server.deps import (
    WriteGate,
    get_container,
    get_idempotency_key,
    require,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/llm-point-embeddings", tags=["collect-point"]
)

ContainerDep = Annotated[Container, Depends(get_container)]
ViewDep = Annotated[CallerContext, Depends(require(LLM_VIEW))]


def point_sessions(container: Container) -> PointSessions:
    """取点位嵌入状态查询与更新用的短事务工厂。Args: container。"""
    return container.database


def point_ai(container: Container) -> AiClient | None:
    """取当前容器装配的 AI 客户端。Args: container。"""
    return container.ai


async def _rebuild_gate(
    container: ContainerDep,
    caller: Annotated[CallerContext, Depends(require(LLM_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteGate:
    """触发向量重建要求 llm:manage 并支持幂等键。

    Args: container, caller, idempotency_key。
    """
    bind_log_context(user_id=str(caller.user_id))
    return WriteGate(
        idempotency=container.idempotency,
        idempotency_key=idempotency_key,
        caller=caller,
    )


RebuildGateDep = Annotated[WriteGate, Depends(_rebuild_gate)]


@router.get(
    "",
    response_model=ApiResponse[PointEmbeddingStatusOut],
    summary="查看点位智能搜索嵌入状态",
)
async def read_status(
    container: ContainerDep,
    _viewer: ViewDep,
) -> ApiResponse[PointEmbeddingStatusOut]:
    """返回当前配置的嵌入模型、已确认的活动模型与点位向量进度。

    Args: container, _viewer。
    """
    return ok(
        await state_service.read_status(
            point_sessions(container), point_ai(container)
        )
    )


async def _wake_worker(container: Container, mode: str) -> None:
    await container.pubsub.publish(
        state_service.WAKE_CHANNEL,
        {
            "kind": "point_embedding_rebuild",
            "mode": mode,
            "traceparent": current_traceparent(),
        },
    )


@router.post(
    ":rebuild",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=ApiResponse[PointEmbeddingStatusOut],
    summary="重新生成点位智能搜索向量",
)
async def rebuild_embeddings(
    container: ContainerDep,
    gate: RebuildGateDep,
    body: Annotated[PointEmbeddingRebuildIn | None, Body()] = None,
) -> ApiResponse[PointEmbeddingStatusOut]:
    """确认当前嵌入模型并启动点位向量全量重建或重试失败项。

    Args: container, gate, body。
    """
    mode = body.mode if body is not None else "full"
    result = await gate.run_once(
        endpoint=f"POST:{API_PREFIX}/llm-point-embeddings:rebuild",
        model=PointEmbeddingStatusOut,
        action=lambda: state_service.trigger_rebuild(
            point_sessions(container),
            point_ai(container),
            actor=str(gate.caller.user_id),
            mode=mode,
            wake=lambda: _wake_worker(container, mode),
        ),
    )
    return ok(result, message="已启动点位向量重新生成")

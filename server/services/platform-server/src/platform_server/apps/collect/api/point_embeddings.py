"""智能搜索（采集点位语义索引）的嵌入状态查询与手动向量重建。"""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, status

from lib.auth import CallerContext
from lib.db import AsyncMilvusClient
from lib.logging import bind_log_context, current_traceparent
from lib.web import ApiResponse, ok
from platform_server.ai_client import AiClient
from platform_server.apps.collect.catalog import LLM_MANAGE, LLM_VIEW
from platform_server.apps.collect.schemas.point_search import (
    PointEmbeddingRebuildIn,
    PointEmbeddingRebuildMode,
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
    """获取点位嵌入状态读写的会话工厂。Args: container。"""
    return container.database


def point_vector_sessions(container: Container) -> PointSessions:
    """获取点位语义向量读写的向量库会话工厂。Args: container。"""
    return container.resolved_vector_database


def point_vector_client(container: Container) -> AsyncMilvusClient | None:
    """获取容器装配的点位语义 Milvus 客户端。Args: container。"""
    return container.vector_milvus_client


def point_ai(container: Container) -> AiClient | None:
    """获取容器装配的 AI 客户端。Args: container。"""
    return container.ai


async def _rebuild_gate(
    container: ContainerDep,
    caller: Annotated[CallerContext, Depends(require(LLM_MANAGE))],
    idempotency_key: Annotated[str | None, Depends(get_idempotency_key)],
) -> WriteGate:
    """构建支持幂等校验的向量重建写入门控。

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
    """返回点位嵌入模型配置与向量构建进度。

    Args: container, _viewer。
    """
    vector_client = point_vector_client(container)
    if vector_client is not None:
        return ok(
            await state_service.read_status(
                point_sessions(container),
                point_ai(container),
                vector_client=vector_client,
            )
        )
    return ok(
        await state_service.read_status(
            point_sessions(container),
            point_ai(container),
            vector_database=point_vector_sessions(container),
        )
    )


async def _wake_worker(container: Container, mode: str) -> None:
    """发布向量重建唤醒事件。Args: container, mode。"""
    await container.pubsub.publish(
        state_service.WAKE_CHANNEL,
        {
            "kind": "point_embedding_rebuild",
            "mode": mode,
            "traceparent": current_traceparent(),
        },
    )


async def _trigger_rebuild(
    container: Container, gate: WriteGate, mode: PointEmbeddingRebuildMode
) -> PointEmbeddingStatusOut:
    """按当前向量存储后端触发点位向量重建或失败重试。

    Args: container, gate, mode。
    """
    vector_client = point_vector_client(container)
    if vector_client is not None:
        return await state_service.trigger_rebuild(
            point_sessions(container),
            point_ai(container),
            actor=str(gate.caller.user_id),
            mode=mode,
            wake=lambda: _wake_worker(container, mode),
            vector_client=vector_client,
        )
    return await state_service.trigger_rebuild(
        point_sessions(container),
        point_ai(container),
        actor=str(gate.caller.user_id),
        mode=mode,
        wake=lambda: _wake_worker(container, mode),
        vector_database=point_vector_sessions(container),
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
    """确认当前嵌入模型并启动点位向量重建或重试。

    Args: container, gate, body。
    """
    mode = body.mode if body is not None else "full"
    result = await gate.run_once(
        endpoint=f"POST:{API_PREFIX}/llm-point-embeddings:rebuild",
        model=PointEmbeddingStatusOut,
        action=lambda: _trigger_rebuild(container, gate, mode),
    )
    return ok(result, message="已启动点位向量重新生成")

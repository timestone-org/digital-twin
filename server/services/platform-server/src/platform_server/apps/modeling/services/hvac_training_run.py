"""空调训练消费者调用建模服务的入口，按冻结运行定位训练版本。"""

import uuid

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import PermissionDenied
from platform_server.apps.modeling.catalog import (
    MODELING_PUBLISH,
    MODELING_RUN,
    MODELING_VIEW,
)
from platform_server.apps.modeling.crud import (
    model_version_crud,
    pipeline_crud,
    run_crud,
)
from platform_server.apps.modeling.errors import GraphInvalid, RunNotPublishable
from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.operators.hvac_source import (
    STARTUP_SOURCE,
    HvacStartupSourceConfig,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.run import RunStartIn
from platform_server.apps.modeling.services.run_service import (
    RunContext,
    start_run,
)


def require_workflow_training(permissions: frozenset[str]) -> None:
    """校验执行并应用工作流的权限。Args: permissions。"""
    if (
        not {"ac:view", MODELING_VIEW, MODELING_RUN, MODELING_PUBLISH}
        <= permissions
    ):
        raise PermissionDenied(
            "工作流训练需要空调查看和工作流查看、运行、发布权限"
        )


async def training_source(
    session: AsyncSession, pipeline_id: uuid.UUID, room_id: uuid.UUID
) -> HvacStartupSourceConfig:
    """锁定并校验房间训练源。Args: session, pipeline_id, room_id。"""
    pipeline = await pipeline_crud.lock(session, pipeline_id)
    if pipeline is None:
        raise GraphInvalid("所选训练工作流不存在")
    graph = PipelineGraph.model_validate(pipeline.graph_json)
    return _source(graph, room_id)


def _source(
    graph: PipelineGraph, room_id: uuid.UUID
) -> HvacStartupSourceConfig:
    if any(not registry.has(node.operator) for node in graph.nodes):
        raise GraphInvalid("所选工作流包含未注册的算子")
    sources = [
        node
        for node in graph.nodes
        if registry.get(node.operator).CATEGORY == "source"
    ]
    if len(sources) != 1 or sources[0].operator != STARTUP_SOURCE:
        raise GraphInvalid("请选择只有一个空调开机观测源的工作流")
    try:
        source = HvacStartupSourceConfig.model_validate(sources[0].config)
    except ValidationError as error:
        raise GraphInvalid("所选工作流的开机观测源配置不完整") from error
    if source.room_id != room_id:
        raise GraphInvalid("工作流的开机观测源属于其他房间")
    return source


async def frozen_batch(
    session: AsyncSession, run_id: uuid.UUID, room_id: uuid.UUID
) -> uuid.UUID | None:
    """读取原派发冻结的批次。Args: session, run_id, room_id。"""
    previous = await run_crud.get(session, run_id)
    if previous is None:
        raise RunNotPublishable("本次派发的工作流运行已不存在")
    return _source(
        PipelineGraph.model_validate(previous.graph_snapshot), room_id
    ).precomputed_batch_id


async def start_hvac_run(
    session: AsyncSession, pipeline_id: uuid.UUID, context: RunContext
) -> uuid.UUID:
    """执行选定图并保留结果帧。Args: session, pipeline_id, context。"""
    run = await start_run(
        session,
        pipeline_id=pipeline_id,
        payload=RunStartIn(is_keeping_frames=True),
        context=context,
    )
    return run.id


async def trained_version_id(
    session: AsyncSession, run_id: uuid.UUID
) -> uuid.UUID | None:
    """查询该次运行的产物，终态失败时返回原因。Args: session, run_id。"""
    run = await run_crud.get(session, run_id)
    if run is None or run.status in {"failed", "cancelled"}:
        raise RunNotPublishable(
            run.error_text if run and run.error_text else "工作流训练未成功"
        )
    version = await model_version_crud.get_by_run(session, run_id)
    if version:
        return version.id
    if run.status == "succeeded" and run.publication_status != "pending":
        raise RunNotPublishable(
            run.publication_error or "工作流没有生成可用模型版本"
        )
    return None

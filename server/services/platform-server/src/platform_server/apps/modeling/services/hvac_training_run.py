"""提供空调工作流训练的源校验、运行发起与冻结参数读取能力。"""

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
from platform_server.apps.modeling.operators.hvac_event_filter import (
    StartupFilterConfig,
)
from platform_server.apps.modeling.operators.hvac_source import (
    EVENT_FILTER,
    EVENT_SOURCE,
    SHUTDOWN_SOURCE,
    STARTUP_SOURCE,
    HvacShutdownSourceConfig,
    HvacStartupSourceConfig,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.run import RunStartIn
from platform_server.apps.modeling.services.graph_walk import prediction_path
from platform_server.apps.modeling.services.run_service import (
    RunContext,
    start_run,
)


def is_shutdown_training(
    source: HvacStartupSourceConfig | HvacShutdownSourceConfig,
) -> bool:
    """判断训练源配置是否为停机观测源。Args: source。"""
    return isinstance(source, HvacShutdownSourceConfig)


def startup_batch(
    source: HvacStartupSourceConfig | HvacShutdownSourceConfig,
) -> uuid.UUID | None:
    """返回开机训练源关联的预计算批次标识。Args: source。"""
    return (
        source.precomputed_batch_id
        if isinstance(source, HvacStartupSourceConfig)
        else None
    )


def require_workflow_training(permissions: frozenset[str]) -> None:
    """校验执行并应用空调工作流训练所需权限。Args: permissions。"""
    if (
        not {"ac:view", MODELING_VIEW, MODELING_RUN, MODELING_PUBLISH}
        <= permissions
    ):
        raise PermissionDenied(
            "工作流训练需要空调查看和工作流查看、运行、发布权限"
        )


async def training_source(
    session: AsyncSession, pipeline_id: uuid.UUID, room_id: uuid.UUID
) -> HvacStartupSourceConfig | HvacShutdownSourceConfig:
    """锁定工作流并校验其空调训练源配置。

    Args: session, pipeline_id, room_id。
    """
    pipeline = await pipeline_crud.lock(session, pipeline_id)
    if pipeline is None:
        raise GraphInvalid("所选训练工作流不存在")
    graph = PipelineGraph.model_validate(pipeline.graph_json)
    return _source(graph, room_id)


def _source(
    graph: PipelineGraph, room_id: uuid.UUID
) -> HvacStartupSourceConfig | HvacShutdownSourceConfig:
    """从工作流图中提取并校验唯一的空调观测源配置。Args: graph, room_id。"""
    if any(not registry.has(node.operator) for node in graph.nodes):
        raise GraphInvalid("所选工作流包含未注册的算子")
    sources = [
        node
        for node in graph.nodes
        if registry.get(node.operator).CATEGORY == "source"
    ]
    if len(sources) != 1 or sources[0].operator not in (
        STARTUP_SOURCE,
        EVENT_SOURCE,
        SHUTDOWN_SOURCE,
    ):
        raise GraphInvalid("请选择只有一个空调观测源的工作流")
    try:
        source = (
            HvacStartupSourceConfig.model_validate(sources[0].config)
            if sources[0].operator in (STARTUP_SOURCE, EVENT_SOURCE)
            else HvacShutdownSourceConfig.model_validate(sources[0].config)
        )
        if sources[0].operator == EVENT_SOURCE:
            gate = _event_filter(graph)
            if gate is not None:
                source = source.model_copy(
                    update={
                        "serial": gate.serial,
                        "running_set": gate.running_set,
                    }
                )
        if (
            isinstance(source, HvacShutdownSourceConfig)
            and source.target != "loss_minutes"
        ):
            raise GraphInvalid("关机训练工作流必须使用首次失标目标")
    except ValidationError as error:
        raise GraphInvalid("所选工作流的开机观测源配置不完整") from error
    if source.room_id != room_id:
        raise GraphInvalid("工作流的开机观测源属于其他房间")
    return source


def _event_filter(graph: PipelineGraph) -> StartupFilterConfig | None:
    """提取回归训练路径上的开机筛选配置。Args: graph。"""
    filters = [n for n in graph.nodes if n.operator == EVENT_FILTER]
    if not filters:
        return None
    path = {
        key
        for n in graph.nodes
        if registry.get(n.operator).MODEL_TASK == "regression"
        for key in prediction_path(graph, n.id)
    }
    active = [n for n in filters if n.id in path]
    if len(active) > 1:
        raise GraphInvalid("训练路径包含多个开机筛选，无法确定生效范围")
    return (
        StartupFilterConfig.model_validate(active[0].config) if active else None
    )


async def frozen_event_filter(
    session: AsyncSession, run_id: uuid.UUID
) -> StartupFilterConfig | None:
    """读取指定运行冻结快照中的开机筛选配置。Args: session, run_id。"""
    run = await run_crud.get(session, run_id)
    if run is None:
        raise RunNotPublishable("找不到已采用版本的训练记录")
    return _event_filter(PipelineGraph.model_validate(run.graph_snapshot))


async def frozen_batch(
    session: AsyncSession, run_id: uuid.UUID, room_id: uuid.UUID
) -> uuid.UUID | None:
    """读取指定运行冻结快照中的预计算批次标识。

    Args: session, run_id, room_id。
    """
    previous = await run_crud.get(session, run_id)
    if previous is None:
        raise RunNotPublishable("本次派发的工作流运行已不存在")
    source = _source(
        PipelineGraph.model_validate(previous.graph_snapshot), room_id
    )
    return (
        source.precomputed_batch_id
        if isinstance(source, HvacStartupSourceConfig)
        else None
    )


async def start_hvac_run(
    session: AsyncSession, pipeline_id: uuid.UUID, context: RunContext
) -> uuid.UUID:
    """发起保留全量结果帧的工作流训练运行。

    Args: session, pipeline_id, context。
    """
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
    """查询工作流运行生成的模型版本标识。Args: session, run_id。"""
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

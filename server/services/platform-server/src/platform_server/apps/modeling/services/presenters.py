"""将建模数据记录转换为对外响应模型。"""

from typing import Any, cast

from platform_server.apps.modeling.canvas_protocol import (
    omit_canvas_field,
    require_canvas,
)
from platform_server.apps.modeling.errors import GraphInvalid
from platform_server.apps.modeling.models import (
    ModelingNodeRun,
    ModelingPipeline,
    ModelingRun,
)
from platform_server.apps.modeling.protocols import (
    NodeRunStatus,
    RunStatus,
    RunTrigger,
)
from platform_server.apps.modeling.schemas import (
    NodeRunOut,
    NodeRunSummaryOut,
    PipelineGraph,
    PipelineOut,
    PipelineSummaryOut,
    RunOut,
    RunSummaryOut,
)
from platform_server.apps.modeling.schemas.run import PublicationStatus
from platform_server.apps.modeling.services.graph_revision import (
    computation_key,
    draft_computation_key,
    revision_of,
)
from platform_server.apps.modeling.services.jsonshape import as_dict, as_list
from platform_server.apps.modeling.services.legacy_hvac_graph import (
    explicit_event_filters,
)


def editable_graph(raw: dict[str, Any]) -> PipelineGraph:
    """将持久化计算图解析为可编辑形态。Args: raw。"""
    return explicit_event_filters(graph_of(raw))


def graph_of(raw: dict[str, Any]) -> PipelineGraph:
    """解析持久化计算图，兼容异常的旧版结构退化为空图。Args: raw。"""
    try:
        return PipelineGraph.model_validate(raw)
    except ValueError as error:
        if raw.get("format_version", "1.0") != "1.0" or "observations" in raw:
            raise GraphInvalid(
                "无法读取这个版本的工作流图，请更新客户端并核对格式"
            ) from error
        return PipelineGraph()


def to_pipeline_summary(row: ModelingPipeline) -> PipelineSummaryOut:
    """将工作流记录转换为列表摘要。Args: row。"""
    raw_nodes = as_list(row.graph_json.get("nodes"))
    return PipelineSummaryOut(
        id=row.id,
        code=row.code,
        name=row.name,
        description=row.description,
        folder_id=row.folder_id,
        node_count=len(raw_nodes)
        + sum(
            1
            for node in raw_nodes
            if as_dict(node).get("operator") == "hvac_startup_source"
        ),
        source_table_codes=[str(item) for item in row.source_table_codes],
        created_by_name=row.created_by_name,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def to_pipeline_out(
    row: ModelingPipeline,
    *,
    graph: PipelineGraph | None = None,
) -> PipelineOut:
    """将工作流记录转换为包含计算图的详情。Args: row, graph。"""
    summary = to_pipeline_summary(row)
    resolved = editable_graph(row.graph_json) if graph is None else graph
    require_canvas(resolved.format_version)
    return PipelineOut(
        **summary.model_dump(),
        graph=resolved,
        computation_key=(
            "" if omit_canvas_field(None) else draft_computation_key(resolved)
        ),
        graph_revision=revision_of(row.graph_json),
    )


def to_run_summary(row: ModelingRun) -> RunSummaryOut:
    """将运行记录转换为列表摘要。Args: row。"""
    return RunSummaryOut(
        id=row.id,
        pipeline_id=row.pipeline_id,
        status=_run_status(row.status),
        trigger=_trigger(row.trigger),
        started_at=row.started_at,
        finished_at=row.finished_at,
        duration_ms=row.duration_ms,
        row_count=row.row_count,
        is_source_truncated=row.source_truncated,
        is_keeping_frames=row.is_keeping_frames,
        error_text=row.error_text,
        created_by_name=row.created_by_name,
        created_at=row.created_at,
        auto_publish=bool(row.auto_publish),
        publication_status=cast(
            "PublicationStatus", row.publication_status or "not_requested"
        ),
        publication_error=row.publication_error,
    )


def to_run_out(
    row: ModelingRun,
    nodes: list[ModelingNodeRun],
    *,
    graph: PipelineGraph | None = None,
) -> RunOut:
    """将运行记录与节点摘要转换为运行详情。Args: row, nodes, graph。"""
    summary = to_run_summary(row)
    resolved = graph_of(row.graph_snapshot) if graph is None else graph
    require_canvas(resolved.format_version)
    return RunOut(
        **summary.model_dump(),
        graph=resolved,
        computation_key=computation_key(resolved),
        nodes=[to_node_summary(node) for node in nodes],
    )


def to_node_summary(row: ModelingNodeRun) -> NodeRunSummaryOut:
    """将节点运行记录转换为状态摘要。Args: row。"""
    return NodeRunSummaryOut(
        node_id=row.node_id,
        operator=row.operator,
        alias=row.alias,
        ordinal=row.ordinal,
        status=_node_status(row.status),
        duration_ms=row.duration_ms,
        has_preview=bool(row.preview_json),
        error_text=row.error_text,
    )


def to_node_out(row: ModelingNodeRun) -> NodeRunOut:
    """将节点运行记录转换为包含预览摘要的详情。Args: row。"""
    summary = to_node_summary(row)
    return NodeRunOut(
        **summary.model_dump(),
        preview=row.preview_json or {},
        is_preview_truncated=row.preview_truncated,
        exported_ports=sorted(row.frames_json or {}),
        report=row.report_json,
        fitted=row.fitted_json,
    )


def _run_status(raw: str) -> RunStatus:
    """转换运行状态字面量。Args: raw。"""
    return cast("RunStatus", raw)


def _node_status(raw: str) -> NodeRunStatus:
    """转换节点运行状态字面量。Args: raw。"""
    return cast("NodeRunStatus", raw)


def _trigger(raw: str) -> RunTrigger:
    """转换运行触发来源字面量。Args: raw。"""
    return cast("RunTrigger", raw)

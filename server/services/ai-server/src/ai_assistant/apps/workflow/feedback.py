"""从获授权的运行读取各算子有界证据。"""

import asyncio
import uuid
from dataclasses import dataclass
from http import HTTPStatus
from typing import Literal, NoReturn

from pydantic import BaseModel, ConfigDict, Field, JsonValue, ValidationError

from ai_assistant.apps.workflow.errors import (
    WorkflowEvidenceNotFound,
    WorkflowRunNotFinished,
)
from ai_assistant.apps.workflow.schemas import WorkflowGraph, WorkflowProposalIn
from ai_assistant.upstream.platform import PlatformClient, PlatformUnavailable
from lib.errors import PermissionDenied, Unauthenticated

_NODE_FIELDS = ("id", "operator", "alias", "config")  # 节点比对字段
_MODEL_MAX_METRICS_PER_STEP = 16  # 单步指标上限
_MODEL_METRICS_PER_RUN = 400  # 单次运行指标总上限
_PRIORITY_METRICS = (  # 优先保留的指标键
    "metrics.test_rows",
    "metrics.mae",
    "metrics.rmse",
    "metrics.r2",
    "metrics.mape",
    "metrics.max_error",
    "metrics.residual_mean",
    "metrics.residual_std",
    "metrics.accuracy",
    "metrics.f1",
    "metrics.f1_macro",
    "metrics.f1_weighted",
    "metrics.precision_macro",
    "metrics.recall_macro",
    "metrics.auc",
    "metrics.roc_auc",
    "metrics.pr_auc",
    "metrics.cv_mean",
    "metrics.cv_std",
    "metrics.fold_count",
    "metrics.silhouette",
    "metrics.cluster_count",
    "metrics.noise_rows",
    "metrics.noise_ratio",
    "metrics.anomaly_rate",
    "metrics.threshold",
    "metrics.coverage",
    "metrics.fit_rows",
    "metrics.calibration_rows",
    "report.train_rmse",
    "report.test_rmse",
    "report.train_r2",
    "report.test_r2",
    "report.train_accuracy",
    "report.test_accuracy",
    "report.alert_count",
    "frame.rows",
    "frame.cols",
    "frame.max_null_ratio",
    "train.rows",
    "test.rows",
    "train.max_null_ratio",
    "test.max_null_ratio",
    "scored.rows",
    "scored.max_null_ratio",
    "report.dropped",
    "report.dropped_blank",
)
RunStatus = Literal[
    "pending", "running", "cancelling", "cancelled", "succeeded", "failed"
]


class SavedGraph(BaseModel):
    """草稿对照使用的平台保存图与计算标识。"""

    graph: dict[str, JsonValue] = Field(default_factory=dict)
    computation_key: str = ""


class RunSnapshot(SavedGraph):
    """校验运行数据归属的冻结图。"""

    pipeline_id: uuid.UUID
    status: RunStatus


class StepEvidence(BaseModel):
    """平台提供的单步诊断状态与聚合结果。"""

    model_config = ConfigDict(allow_inf_nan=False)
    node_id: str
    operator: str
    status: str
    duration_ms: int | None
    has_preview: bool
    is_preview_truncated: bool
    is_metrics_truncated: bool
    failure_category: str | None
    evaluation_sample_key: str | None
    metrics: dict[str, int | float] = Field(max_length=24)


class OperatorResults(BaseModel):
    """一次运行的逐步结果。"""

    run_id: uuid.UUID
    pipeline_id: uuid.UUID
    status: RunStatus
    row_count: int | None
    is_source_truncated: bool
    steps: list[StepEvidence] = Field(max_length=200)


@dataclass(frozen=True)
class RunFeedback:
    """可展示的运行证据与它涉及的算子。"""

    evidence: dict[str, object]
    operator_codes: tuple[str, ...]


def reraise_evidence(error: PlatformUnavailable) -> NoReturn:
    """保留授权失败或记录缺失的语义。Args: error。"""
    if error.upstream_status == HTTPStatus.UNAUTHORIZED:
        raise Unauthenticated("身份信息已过期，请重新登录") from error
    if error.upstream_status == HTTPStatus.FORBIDDEN:
        raise PermissionDenied("没有读取本次工作流或运行的权限") from error
    if error.upstream_status == HTTPStatus.NOT_FOUND:
        raise WorkflowEvidenceNotFound("工作流或运行记录不存在") from error
    raise error


def _computed_snapshot(graph: WorkflowGraph) -> tuple[object, object]:
    """提取用于比对的节点与连线快照。Args: graph。"""
    configs = sorted(
        ((node.id, node.operator, node.config) for node in graph.nodes),
        key=lambda item: item[0],
    )
    edges = sorted(
        (edge.from_node, edge.from_port, edge.to_node, edge.to_port)
        for edge in graph.edges
    )
    return configs, edges


def _project_graph(graph: dict[str, JsonValue]) -> WorkflowGraph | None:
    """将原始图数据投影为可校验的工作流图。Args: graph。"""
    nodes = graph.get("nodes")
    if not isinstance(nodes, list):
        return None
    projected: list[dict[str, JsonValue]] = []
    for node in nodes:
        if not isinstance(node, dict):
            return None
        projected.append({key: node.get(key) for key in _NODE_FIELDS})
    try:
        return WorkflowGraph.model_validate(
            {"nodes": projected, "edges": graph.get("edges")}
        )
    except ValidationError:
        return None


def _matches(graph: dict[str, JsonValue], current: WorkflowGraph) -> bool:
    """判断原始图与当前草稿的计算内容是否一致。Args: graph, current。"""
    payload = _project_graph(graph)
    return payload is not None and _computed_snapshot(
        payload
    ) == _computed_snapshot(current)


def saved_compute_key(raw: object, current: WorkflowGraph) -> str | None:
    """只在草稿对应已保存图时复用平台计算标识。Args: raw, current。"""
    try:
        saved = SavedGraph.model_validate(raw)
    except ValidationError:
        return None
    if saved.computation_key and _matches(saved.graph, current):
        return saved.computation_key
    return None


async def _read_run(
    platform: PlatformClient, headers: dict[str, str], run_id: uuid.UUID
) -> RunSnapshot:
    """读取并校验单次运行摘要。Args: platform, headers, run_id。"""
    try:
        raw = await platform.workflow_run(headers, run_id)
    except PlatformUnavailable as error:
        reraise_evidence(error)
    try:
        return RunSnapshot.model_validate(raw)
    except ValidationError as error:
        raise PlatformUnavailable("平台运行摘要无法识别") from error


async def _read_steps(
    platform: PlatformClient, headers: dict[str, str], run_id: uuid.UUID
) -> OperatorResults:
    """读取并校验运行的逐算子结果。Args: platform, headers, run_id。"""
    try:
        raw = await platform.workflow_operator_results(headers, run_id)
    except PlatformUnavailable as error:
        reraise_evidence(error)
    try:
        return OperatorResults.model_validate(raw)
    except ValidationError as error:
        raise PlatformUnavailable("平台逐算子结果无法识别") from error


def _step_evidence(
    step: StepEvidence, *, is_metrics_clipped: bool
) -> dict[str, object]:
    """构造单步诊断摘要。Args: step, is_metrics_clipped。"""
    result: dict[str, object] = {
        "node_id": step.node_id,
        "operator": step.operator,
        "status": step.status,
        "has_preview": step.has_preview,
    }
    items = (
        ("duration_ms", step.duration_ms),
        ("failure_category", step.failure_category),
        ("evaluation_sample_key", step.evaluation_sample_key),
        ("is_preview_truncated", True if step.is_preview_truncated else None),
        (
            "is_metrics_truncated",
            True if step.is_metrics_truncated or is_metrics_clipped else None,
        ),
    )
    result.update((key, value) for key, value in items if value is not None)
    return result


def _prompt_metrics(step: StepEvidence, limit: int) -> dict[str, int | float]:
    """按优先级筛选单步指标。Args: step, limit。"""
    ordered = dict.fromkeys((*_PRIORITY_METRICS, *step.metrics))
    eligible = [key for key in ordered if key in step.metrics]
    return {key: step.metrics[key] for key in eligible[:limit]}


def _prompt_results(
    results: OperatorResults,
) -> tuple[list[dict[str, object]], dict[str, dict[str, int | float]]]:
    """组装各算子摘要与受限指标集合。Args: results。"""
    limit = min(
        _MODEL_MAX_METRICS_PER_STEP,
        max(1, _MODEL_METRICS_PER_RUN // max(1, len(results.steps))),
    )
    steps: list[dict[str, object]] = []
    metrics: dict[str, dict[str, int | float]] = {}
    for step in results.steps:
        selected = _prompt_metrics(step, limit)
        steps.append(
            _step_evidence(
                step, is_metrics_clipped=len(step.metrics) > len(selected)
            )
        )
        if selected:
            metrics[step.node_id] = selected
    return steps, metrics


async def read_feedback(
    platform: PlatformClient,
    headers: dict[str, str],
    request: WorkflowProposalIn,
    run_id: uuid.UUID | None,
    draft_key: str | None,
) -> RunFeedback | None:
    """读取本工作流终态运行。

    Args: platform, headers, request, run_id, draft_key。
    """
    if run_id is None:
        return None
    run = await _read_run(platform, headers, run_id)
    if run.pipeline_id != request.pipeline_id:
        raise WorkflowEvidenceNotFound("该运行不属于当前工作流")
    if run.status not in {"failed", "succeeded", "cancelled"}:
        raise WorkflowRunNotFinished("请在本次运行结束后读取反馈")
    results = await _read_steps(platform, headers, run_id)
    if (results.run_id, results.pipeline_id, results.status) != (
        run_id,
        request.pipeline_id,
        run.status,
    ):
        raise PlatformUnavailable("平台运行快照与逐算子结果不一致")
    steps, metrics = _prompt_results(results)
    return RunFeedback(
        evidence={
            "run_id": str(run_id),
            "status": results.status,
            "rows": results.row_count,
            "is_source_truncated": results.is_source_truncated,
            "matches_current_graph": (
                draft_key is not None and run.computation_key == draft_key
            )
            or _matches(run.graph, request.graph),
            "operators": steps,
            "operator_metrics": metrics,
        },
        operator_codes=tuple(step.operator for step in results.steps),
    )


async def read_feedback_context(
    platform: PlatformClient,
    headers: dict[str, str],
    request: WorkflowProposalIn,
    draft_key: str | None,
) -> tuple[dict[str, object], tuple[str, ...]]:
    """读取当前和基准。Args: platform, headers, request, draft_key。"""
    baseline_id = request.baseline_run_id
    if baseline_id == request.run_id:
        baseline_id = None
    current, baseline = await asyncio.gather(
        read_feedback(platform, headers, request, request.run_id, draft_key),
        read_feedback(platform, headers, request, baseline_id, draft_key),
        return_exceptions=True,
    )
    if isinstance(current, BaseException):
        raise current
    if isinstance(baseline, BaseException):
        raise baseline
    evidence: dict[str, object] = {
        "run_feedback": None if current is None else current.evidence,
    }
    if baseline is not None:
        evidence["baseline_feedback"] = baseline.evidence
    return evidence, (
        *(() if current is None else current.operator_codes),
        *(() if baseline is None else baseline.operator_codes),
    )

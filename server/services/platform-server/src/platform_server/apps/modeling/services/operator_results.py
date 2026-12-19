"""读取整次运行的逐算子证据，投影统计数字与状态。"""

import math
import re
import uuid
from collections.abc import Iterable, Mapping
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud import node_run_crud
from platform_server.apps.modeling.models import ModelingNodeRun
from platform_server.apps.modeling.operators.classification_average import (
    METRIC_KEYS,
)
from platform_server.apps.modeling.protocols import ACTIVE_RUN_STATUSES
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.operator_results import (
    FailureCategory,
    MetricValue,
    OperatorResultOut,
    OperatorResultStatus,
    RunOperatorResultsOut,
)
from platform_server.apps.modeling.services import presenters, run_service
from platform_server.apps.modeling.services.graph_walk import topological_order

MAX_METRICS = 24
_SAFE_INTEGER_BITS = 53
_PORT = re.compile(r"^[a-zA-Z0-9_]{1,40}$")
_DIGEST = re.compile(r"^[a-f0-9]{64}$")
_SHAPE = ("rows", "cols")
_NUMBERS = (
    "mae",
    "rmse",
    "mse",
    "r2",
    "mape",
    "max_error",
    "residual_mean",
    "residual_std",
    "residual_p05",
    "residual_p95",
    "residual_max_abs",
    "accuracy",
    "precision",
    "recall",
    "f1",
    *(
        f"{name}_{mode}"
        for name in METRIC_KEYS
        for mode in ("macro", "weighted")
    ),
    "auc",
    "roc_auc",
    "pr_auc",
    "cv_mean",
    "cv_std",
    "fold_count",
    "folds",
    "score_mean",
    "score_std",
    "score_worst",
    "silhouette",
    "cluster_count",
    "noise_rows",
    "noise_ratio",
    "inertia",
    "aic",
    "bic",
    "warning_count",
    "anomaly_rate",
    "threshold",
    "raw_threshold",
    "score_scale",
    "fit_rows",
    "calibration_rows",
    "coverage",
    "n_samples",
    "rows",
    "row_count",
    "input_rows",
    "output_rows",
    "dropped_rows",
    "missing_count",
    "missing_rate",
    "train_rows",
    "test_rows",
    "training_rows",
)
_REPORT_KEYS = frozenset(
    {
        "train_rows",
        "test_rows",
        "training_rows",
        "dropped_rows",
        "missing_count",
        "train_rmse",
        "test_rmse",
        "train_r2",
        "test_r2",
        "train_accuracy",
        "test_accuracy",
    }
)
_REPORT_COUNTERS = {
    "rows": ("before", "after", "dropped", "dropped_blank", "ratio_actual"),
    "columns": ("added_total", "removed_total", "kept"),
    "fits": ("train_rows", "total_rows"),
}
_FAILURE_GROUPS: tuple[tuple[FailureCategory, tuple[str, ...]], ...] = (
    ("columns", ("列", "column", "feature")),
    ("parameters", ("参数", "configuration", "schema")),
    ("samples", ("样本", "数据量", "sample", "empty")),
    ("inputs", ("输入", "端口", "port", "input")),
)

MetricItem = tuple[str, MetricValue]


def _mapping(raw: object) -> Mapping[str, object]:
    return cast("Mapping[str, object]", raw) if isinstance(raw, dict) else {}


def _list(raw: object) -> list[object]:
    return cast("list[object]", raw) if isinstance(raw, list) else []


def _number(raw: object) -> MetricValue | None:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    if isinstance(raw, int) and raw.bit_length() > _SAFE_INTEGER_BITS:
        return None
    return raw if math.isfinite(raw) else None


def _from_mapping(
    raw: object, prefix: str, keys: tuple[str, ...]
) -> Iterable[MetricItem]:
    values = _mapping(raw)
    for key in keys:
        number = _number(values.get(key))
        if number is not None:
            yield f"{prefix}.{key}", number


def _from_preview(raw: object) -> Iterable[MetricItem]:
    for port, payload in _mapping(raw).items():
        if _PORT.fullmatch(port) is None:
            continue
        values = _mapping(payload)
        yield from _from_mapping(values.get("metrics"), port, _NUMBERS)
        yield from _from_mapping(values.get("shape"), port, _SHAPE)
        max_null = _max_null_ratio(values.get("columns"))
        if max_null is not None:
            yield f"{port}.max_null_ratio", max_null
        sample_rows = _number(values.get("evaluation_sample_rows"))
        if (
            port == "metrics"
            and isinstance(sample_rows, int)
            and sample_rows > 0
        ):
            yield "metrics.test_rows", sample_rows


def _from_report(raw: object) -> Iterable[MetricItem]:
    alert_count = 0
    for raw_block in _list(_mapping(raw).get("blocks")):
        block = _mapping(raw_block)
        kind = block.get("kind")
        payload = block.get("payload")
        if not isinstance(kind, str):
            continue
        alert_count += sum(
            1
            for note in _list(_mapping(payload).get("notes"))
            if _mapping(note).get("level") == "alert"
        )
        yield from _from_mapping(
            payload, "report", _REPORT_COUNTERS.get(kind, ())
        )
        if kind != "breakdown":
            continue
        for raw_item in _list(_mapping(payload).get("items")):
            item = _mapping(raw_item)
            key = item.get("key")
            number = _number(item.get("value"))
            if (
                isinstance(key, str)
                and key in _REPORT_KEYS
                and number is not None
            ):
                yield f"report.{key}", number
    if alert_count:
        yield "report.alert_count", alert_count


def _max_null_ratio(raw: object) -> MetricValue | None:
    ratios = [
        value
        for column in _list(raw)
        if (value := _number(_mapping(column).get("null_ratio"))) is not None
    ]
    return max(ratios) if ratios else None


def _collect_metrics(
    preview: object, report: object
) -> tuple[dict[str, MetricValue], bool]:
    evidence = dict(_from_preview(preview))
    for key, value in _from_report(report):
        evidence.setdefault(key, value)
    return (
        dict(list(evidence.items())[:MAX_METRICS]),
        len(evidence) > MAX_METRICS,
    )


def _evaluation_key(preview: object) -> str | None:
    raw = _mapping(_mapping(preview).get("metrics")).get(
        "evaluation_sample_key"
    )
    return raw if isinstance(raw, str) and _DIGEST.fullmatch(raw) else None


def _failure_category(row: ModelingNodeRun) -> FailureCategory | None:
    if row.status != "failed":
        return None
    text = (row.error_text or "").lower()
    for kind, words in _FAILURE_GROUPS:
        if any(word in text for word in words):
            return kind
    return "unknown"


def _recorded_step(row: ModelingNodeRun) -> OperatorResultOut:
    summary = presenters.to_node_summary(row)
    metrics, is_truncated = _collect_metrics(row.preview_json, row.report_json)
    return OperatorResultOut(
        node_id=summary.node_id,
        operator=summary.operator,
        alias=summary.alias,
        ordinal=summary.ordinal,
        status=summary.status,
        duration_ms=summary.duration_ms,
        has_preview=summary.has_preview,
        is_preview_truncated=row.preview_truncated,
        is_metrics_truncated=is_truncated,
        failure_category=_failure_category(row),
        evaluation_sample_key=_evaluation_key(row.preview_json),
        metrics=metrics,
    )


def _missing_steps(
    graph: PipelineGraph, steps: list[OperatorResultOut], *, is_active: bool
) -> list[OperatorResultOut]:
    recorded = {step.node_id for step in steps}
    nodes = graph.node_by_id()
    order = dict.fromkeys((*topological_order(graph), *nodes))
    start = max((step.ordinal for step in steps), default=-1) + 1
    status: OperatorResultStatus = "pending" if is_active else "unavailable"
    return [
        OperatorResultOut(
            node_id=node_id,
            operator=nodes[node_id].operator,
            alias=nodes[node_id].alias or None,
            ordinal=ordinal,
            status=status,
            duration_ms=None,
            has_preview=False,
            is_preview_truncated=False,
            is_metrics_truncated=False,
            failure_category=None,
            evaluation_sample_key=None,
            metrics={},
        )
        for ordinal, node_id in enumerate(
            (node_id for node_id in order if node_id not in recorded), start
        )
    ]


async def read_operator_results(
    session: AsyncSession, run_id: uuid.UUID, *, can_read_hvac: bool
) -> RunOperatorResultsOut:
    """读取授权运行及其逐步结果。Args: session, run_id, can_read_hvac。"""
    run = await run_service.require_run_data_access(
        session, run_id, can_read_hvac=can_read_hvac
    )
    records = await node_run_crud.list_operator_results(session, run_id)
    summary = presenters.to_run_summary(run)
    steps = [_recorded_step(row) for row in records]
    steps.extend(
        _missing_steps(
            presenters.graph_of(run.graph_snapshot),
            steps,
            is_active=run.status in ACTIVE_RUN_STATUSES,
        )
    )
    return RunOperatorResultsOut(
        run_id=summary.id,
        pipeline_id=summary.pipeline_id,
        status=summary.status,
        row_count=summary.row_count,
        is_source_truncated=summary.is_source_truncated,
        steps=steps,
    )

"""保存定时重训的共同验证样本并比较冻结的回归版本。"""

import asyncio
import math
import uuid
from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import partial
from statistics import mean
from typing import TYPE_CHECKING

from pydantic import BaseModel, StrictBool, StrictFloat, StrictInt

from lib.objectstore import ObjectStore
from platform_server.apps.modeling.crud import (
    deployment_crud,
    model_artifact_crud,
    model_version_crud,
    run_crud,
)
from platform_server.apps.modeling.operators import (
    CHANNEL_BINARY,
    Frame,
    OperatorError,
)
from platform_server.apps.modeling.operators.frame import CellValue
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import artifact_io, presenters
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
    load,
)
from platform_server.apps.modeling.services.inference_task import (
    ArtifactIdentity,
)
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_list,
    as_text,
)
from platform_server.apps.modeling.services.run_executor import (
    NodeOutcome,
    RunOutcome,
)
from platform_server.apps.modeling.services.serving import (
    PredictionRow,
    PredictionValue,
    compile_model,
)
from platform_server.apps.modeling.services.sessions import Sessions

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from platform_server.apps.modeling.models import ModelingRun, ModelVersion
    from platform_server.apps.modeling.services.run_pool import NodePool

_SOURCE_OPERATORS = {"ledger_source", "bdm_source"}
_MAX_ROWS = 100
_MAX_COLUMNS = 64
_MIN_ROWS = 5


type HoldoutCell = StrictBool | StrictFloat | StrictInt | str | None


class Holdout(BaseModel):
    """有界原始测试行，完成发布判定后清除。"""

    columns: list[str]
    target: str
    rows: list[tuple[int, list[HoldoutCell]]]


def source_frame(outcome: RunOutcome) -> Frame | None:
    """只有单一来源且具有时序索引的运行可证明数据边界。"""
    found = [
        node for node in outcome.nodes if node.operator in _SOURCE_OPERATORS
    ]
    if len(found) != 1 or outcome.is_source_truncated:
        return None
    frame = found[0].frames.get("frame")
    return frame if frame and frame.index else None


def source_latest_at(frame: Frame) -> datetime | None:
    """返回真实观测的末时刻。"""
    return _at(max(frame.index)) if frame.index else None


def make_holdout(
    graph: PipelineGraph, outcome: RunOutcome, raw: Frame
) -> Holdout | None:
    """挑选同源时间切分中实际留出的原始行。"""
    split = _connected_split(graph, outcome.nodes)
    if split is None or len(raw.columns) > _MAX_COLUMNS:
        return None
    node = graph.node_by_id()[split.node_id]
    if node.config.get("method", "time_order") != "time_order":
        return None
    target = node.config.get("target_column")
    train = split.frames.get("train")
    test = split.frames.get("test")
    if not isinstance(target, str) or not _ordered_split(train, test):
        return None
    if test is None or target not in raw.keys or target not in test.keys:
        return None
    return _extract_holdout(raw, test, target)


def _connected_split(
    graph: PipelineGraph, nodes: Sequence[NodeOutcome]
) -> NodeOutcome | None:
    splits = [node for node in nodes if node.operator == "split_dataset"]
    models = [node for node in nodes if "model" in node.preview]
    if len(splits) != 1 or len(models) != 1:
        return None
    split, model = splits[0], models[0]
    if not _reaches_train_port(graph, split.node_id, model.node_id):
        return None
    return split


def _reaches_train_port(
    graph: PipelineGraph, split_id: str, model_id: str
) -> bool:
    """确认模型 train 入口由切分 train 端口可达且未混入 test。"""
    train_reached = _reachable_from_port(graph, split_id, "train")
    test_reached = _reachable_from_port(graph, split_id, "test")
    train_sources = [
        edge.from_node
        for edge in graph.edges
        if edge.to_node == model_id and edge.to_port == "train"
    ]
    if not train_sources:
        return False
    return any(
        (
            source == split_id
            and any(
                edge.from_node == split_id
                and edge.from_port == "train"
                and edge.to_node == model_id
                and edge.to_port == "train"
                for edge in graph.edges
            )
        )
        or (source in train_reached and source not in test_reached)
        for source in train_sources
    )


def _reachable_from_port(
    graph: PipelineGraph, start: str, port: str
) -> set[str]:
    reached: set[str] = set()
    walk = [
        edge.to_node
        for edge in graph.edges
        if edge.from_node == start and edge.from_port == port
    ]
    while walk:
        current = walk.pop()
        if current in reached:
            continue
        reached.add(current)
        walk.extend(
            edge.to_node for edge in graph.edges if edge.from_node == current
        )
    return reached


def _ordered_split(train: Frame | None, test: Frame | None) -> bool:
    return bool(
        train
        and train.index
        and test
        and test.index
        and max(train.index) < min(test.index)
    )


def _extract_holdout(raw: Frame, test: Frame, target: str) -> Holdout | None:
    if not raw.index or not test.index:
        return None
    raw_pos, test_pos = raw.position_of(target), test.position_of(target)
    chosen = sorted(
        zip(test.index, test.rows, strict=True),
        reverse=True,
        key=lambda pair: pair[0],
    )[:_MAX_ROWS]
    rows: list[tuple[int, list[HoldoutCell]]] = []
    seen: set[int] = set()
    for timestamp, values in chosen:
        index = bisect_left(raw.index, timestamp)
        if (
            timestamp in seen
            or index == len(raw.index)
            or raw.index[index] != timestamp
            or raw.index[index : index + 2] == (timestamp, timestamp)
        ):
            return None
        seen.add(timestamp)
        found = [_holdout_cell(value) for value in raw.rows[index]]
        raw_target = _number(raw.rows[index][raw_pos])
        if raw_target is not None and raw_target == _number(values[test_pos]):
            rows.append((timestamp, found))
    return Holdout(columns=list(raw.keys), target=target, rows=rows)


def _holdout_cell(value: CellValue) -> HoldoutCell:
    """保留文本与布尔原始值，数值列只保留有限浮点数。Args: value。"""
    if value is None or isinstance(value, (bool, str)):
        return value
    return float(value) if math.isfinite(value) else None


def _number(value: object) -> float | None:
    if isinstance(value, bool):
        return None
    return (
        float(value)
        if isinstance(value, (int, float)) and math.isfinite(value)
        else None
    )


def _at(epoch_ms: int) -> datetime:
    return datetime.fromtimestamp(epoch_ms / 1000, UTC)


def compatible_source(old: PipelineGraph, new: PipelineGraph) -> bool:
    """只有同一个数据来源及同一组配置可共用目标观测。"""
    return _source_identity(old) == _source_identity(new) != []


def _source_identity(
    graph: PipelineGraph,
) -> list[tuple[str, dict[str, object]]]:
    return [
        (
            node.operator,
            {
                k: v
                for k, v in node.config.items()
                if k not in {"since", "until"}
            },
        )
        for node in graph.nodes
        if node.operator in _SOURCE_OPERATORS
    ]


class ValidationUnavailable(Exception):
    """无法证明可比较时保留当前部署。"""


@dataclass(frozen=True)
class _FrozenVersion:
    serving: dict[str, object]
    identity: ArtifactIdentity | None


@dataclass(frozen=True)
class _Evaluation:
    old: _FrozenVersion
    new: _FrozenVersion
    rows: list[PredictionRow]
    actual: list[float]
    task: str


async def rejection_reason(
    sessions: Sessions,
    run_id: uuid.UUID,
    store: ObjectStore | None,
    pool: "NodePool | None",
) -> str | None:
    """用共同留出样本比较两版，返回保留现用版本的原因。"""
    try:
        async with sessions.session() as session:
            request = await _load_evaluation(session, run_id)
        if request is None:
            return None
        if pool is None:
            raise ValidationUnavailable("共同验证没有可用的评估进程")
        async with asyncio.timeout(30):
            old = await _read_artifact(request.old, store)
            new = await _read_artifact(request.new, store)
            errors = await pool.run(
                partial(_evaluate, request, old, new), timeout_s=20
            )
    except (
        ArtifactRejected,
        OperatorError,
        ValidationUnavailable,
        TimeoutError,
    ) as error:
        return f"保留当前模型：{error or '共同验证超时'}"
    return retain_reason(errors)


def retain_reason(errors: tuple[int, float, float]) -> str | None:
    """只有相同样本上的误差严格下降才允许换版。"""
    count, old, new = errors
    if new < old - 1e-9:
        return None
    return (
        f"共同验证 {count} 行，候选误差 {new:.6g} 未低于现用误差 {old:.6g}，"
        "保留当前模型"
    )


async def _load_evaluation(
    session: "AsyncSession", run_id: uuid.UUID
) -> _Evaluation | None:
    run = await run_crud.get(session, run_id)
    if run is None or run.trigger != "schedule":
        return None
    rows = await deployment_crud.for_pipeline(session, run.pipeline_id)
    if not rows:
        return None
    if len(rows) != 1:
        raise ValidationUnavailable("工作流存在多个历史部署，请先清理")
    current = await model_version_crud.get(
        session, rows[0].effective_version_id
    )
    candidate = await model_version_crud.get_by_run(session, run_id)
    if current is None or candidate is None:
        raise ValidationUnavailable("当前或候选版本不可用")
    if current.task == candidate.task == "rule_calculation":
        return None
    if current.task != candidate.task or candidate.task not in {
        "regression",
        "classification",
    }:
        raise ValidationUnavailable("该任务缺少可比较的监督目标")
    old_run = await run_crud.get(session, current.run_id)
    holdout = _qualified(run, old_run, current, candidate)
    old, new = await _load_version(session, current), await _load_version(
        session, candidate
    )
    return _prepare_evaluation(old, new, holdout, candidate.task)


def _qualified(
    run: "ModelingRun",
    old_run: "ModelingRun | None",
    current: "ModelVersion",
    candidate: "ModelVersion",
) -> Holdout:
    if old_run is None or old_run.source_latest_at is None:
        raise ValidationUnavailable(
            "现用版本缺少可核对的历史边界，请先手动训练并发布一次"
        )
    if run.promotion_validation is None or not compatible_source(
        presenters.graph_of(old_run.graph_snapshot),
        presenters.graph_of(run.graph_snapshot),
    ):
        raise ValidationUnavailable("需要同一来源且按时间切分的验证集")
    cohort = Holdout.model_validate(run.promotion_validation)
    if (
        cohort.target != current.target_key
        or cohort.target != candidate.target_key
    ):
        raise ValidationUnavailable("训练目标与验证集不一致")
    cohort.rows = [
        row for row in cohort.rows if _at(row[0]) > old_run.source_latest_at
    ]
    if len(cohort.rows) < _MIN_ROWS:
        raise ValidationUnavailable(
            "晚于现用版本数据边界的共同验证样本少于 5 行"
        )
    return cohort


async def _load_version(
    session: "AsyncSession", version: "ModelVersion"
) -> _FrozenVersion:
    identity = None
    if version.serving_channel == CHANNEL_BINARY:
        row = await model_artifact_crud.get_by_version(session, version.id)
        if row is None:
            raise ValidationUnavailable("冻结版本缺少模型工件")
        identity = ArtifactIdentity(
            row.object_key,
            row.digest,
            row.format_version,
            {key: str(value) for key, value in row.runtime_json.items()},
        )
    return _FrozenVersion(dict(version.serving_json), identity)


def _prepare_evaluation(
    old: _FrozenVersion, new: _FrozenVersion, holdout: Holdout, task: str
) -> _Evaluation:
    old_keys, new_keys = _keys(old), _keys(new)
    if (
        old_keys != new_keys
        or not new_keys
        or not set(new_keys) <= set(holdout.columns)
    ):
        raise ValidationUnavailable("两版入口列与原始验证数据不一致")
    positions = [holdout.columns.index(key) for key in new_keys]
    target = holdout.columns.index(holdout.target)
    rows: list[PredictionRow] = []
    actual: list[float] = []
    for timestamp, values in holdout.rows:
        answer = _number(values[target])
        if answer is not None:
            args: list[PredictionValue] = [
                _prediction_value(values[position]) for position in positions
            ]
            rows.append((args, _at(timestamp)))
            actual.append(answer)
    return _Evaluation(old, new, rows, actual, task)


def _prediction_value(value: HoldoutCell) -> PredictionValue:
    if isinstance(value, int) and not isinstance(value, bool):
        return float(value)
    return value


def _keys(version: _FrozenVersion) -> list[str]:
    return [
        as_text(as_dict(item).get("key"))
        for item in as_list(version.serving.get("entry_columns"))
    ]


async def _read_artifact(
    version: _FrozenVersion, store: ObjectStore | None
) -> bytes | None:
    if version.identity is None:
        return None
    if store is None:
        raise ValidationUnavailable("对象存储不可用")
    return await artifact_io.read_bytes(store, version.identity.key)


def _evaluate(
    request: _Evaluation, old_payload: bytes | None, new_payload: bytes | None
) -> tuple[int, float, float]:
    old = _score(request.old, old_payload, request.rows)
    new = _score(request.new, new_payload, request.rows)
    return (
        len(request.actual),
        prediction_error(old, request.actual, request.task),
        prediction_error(new, request.actual, request.task),
    )


def _score(
    version: _FrozenVersion, payload: bytes | None, rows: list[PredictionRow]
) -> list[float | None]:
    identity = version.identity
    estimator = (
        load(
            payload,
            digest=identity.digest,
            format_version=identity.version,
            runtime=identity.runtime,
        )
        if identity and payload is not None
        else None
    )
    try:
        return compile_model(version.serving, estimator=estimator).predict_many(
            rows
        )
    except OperatorError as error:
        raise ValidationUnavailable(f"共同验证推理失败：{error}") from error


def prediction_error(
    predictions: list[float | None], actual: list[float], task: str
) -> float:
    """回归比较 MAE，分类比较同一批样本上的错误率。"""
    errors: list[float] = []
    for predicted, expected in zip(predictions, actual, strict=True):
        if predicted is None or not math.isfinite(predicted):
            raise ValidationUnavailable("至少一版未能预测全部共同验证样本")
        errors.append(
            abs(predicted - expected)
            if task == "regression"
            else float(predicted != expected)
        )
    if len(errors) < _MIN_ROWS or not all(
        math.isfinite(error) for error in errors
    ):
        raise ValidationUnavailable("共同验证结果不足或超出数值范围")
    return mean(errors)

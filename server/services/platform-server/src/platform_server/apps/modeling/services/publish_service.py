"""将成功运行发布为不可变模型版本并校验可服务性。"""

import uuid
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.crud import model_version_crud, run_crud
from platform_server.apps.modeling.errors import (
    ModelVersionNotFound,
    RunAlreadyPublished,
    RunNotPublishable,
)
from platform_server.apps.modeling.models import ModelVersion
from platform_server.apps.modeling.operators import (
    CHANNEL_BINARY,
    CHANNEL_JSON,
    CONTRACT_MODEL,
    DTYPE_NUMBER,
    OperatorError,
    PredictionPostprocess,
    registry,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import presenters
from platform_server.apps.modeling.services.entry_contract import (
    EntryColumn,
    NodeRecord,
    entry_data_period,
    entry_meta,
    entry_of,
    frame_columns_of,
    record_of,
    serving_input_scope,
    smoke_moment,
    smoke_value_of,
    without_target,
)
from platform_server.apps.modeling.services.graph_walk import (
    prediction_path,
    topological_order,
)
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_text,
    as_texts,
)
from platform_server.apps.modeling.services.model_schema import build_schema
from platform_server.apps.modeling.services.serving import (
    PREDICTION_KEY,
    compile_model,
    serving_format_for_steps,
)


@dataclass(frozen=True)
class _Publishing:
    """封装单次发布校验所需的上下文信息。"""

    graph: PipelineGraph
    records: dict[str, NodeRecord]
    served: list[str]
    model_id: str
    payload: dict[str, Any]
    estimator: object | None = None


@dataclass(frozen=True)
class Publishable:
    """表示运行的发布资格判定及可服务模型元数据。"""

    is_servable: bool
    reason: str
    serving: dict[str, Any]
    feature_keys: tuple[str, ...]
    target_key: str | None
    algo: str
    task: str
    channel: str
    entry_columns: tuple[EntryColumn, ...] = ()
    signature: dict[str, Any] = field(default_factory=dict[str, Any])
    artifact: dict[str, Any] = field(default_factory=dict[str, Any])


def inspect_run(
    graph: PipelineGraph,
    records: dict[str, NodeRecord],
    estimator: object | None = None,
) -> Publishable:
    """检查计算图与运行结果是否满足模型发布与单行推理要求。

    Args: graph, records, estimator。
    """
    nodes = graph.node_by_id()
    model_nodes = model_nodes_of(graph)
    if not model_nodes:
        return _unservable("这条流水线里没有建模算子，没有可发布的模型")
    model_id = model_nodes[0]
    payload = as_dict(record_of(records, model_id).preview.get("model"))
    if not payload:
        return _unservable("这次运行没有产出模型")
    path = prediction_path(graph, model_id)
    if any(
        registry.get(nodes[node_id].operator).SERVING_NEEDS_WINDOW
        for node_id in path
    ):
        return _unservable(
            "滞后 / 滚动特征在单行预测时拿不到历史窗口，本流水线暂不可上线",
            payload,
        )
    publishing = _Publishing(
        graph=graph,
        records=records,
        served=_served_nodes(graph, path),
        model_id=model_id,
        payload=payload,
        estimator=estimator,
    )
    unusable = _channel_refusal(publishing)
    if unusable:
        return _unservable(unusable, payload)
    return _servable(publishing)


def _channel_refusal(publishing: _Publishing) -> str:
    """校验模型拟合结果是否具备可持久化 Serving 载体。Args: publishing。"""
    channel = as_text(publishing.payload.get("serving_channel"))
    if channel == CHANNEL_JSON:
        return ""
    if channel != CHANNEL_BINARY:
        return "这个算法的拟合参数没法用纯数据表达，暂不可上线"
    if not as_dict(record_of(publishing.records, publishing.model_id).artifact):
        return (
            "这个算法的模型存成了一份二进制产物，而这次运行没有留下它——"
            "本部署可能没有配对象存储，请检查后重跑一遍这条流水线再发布"
        )
    return ""


def model_artifact(
    graph: PipelineGraph, records: dict[str, NodeRecord]
) -> dict[str, Any]:
    """获取建模节点的二进制模型产物元信息。Args: graph, records。"""
    model_nodes = model_nodes_of(graph)
    if not model_nodes:
        return {}
    return as_dict(record_of(records, model_nodes[0]).artifact)


def model_nodes_of(graph: PipelineGraph) -> list[str]:
    """按图节点序返回全部产出模型契约的节点 id。Args: graph。"""
    return [
        node.id
        for node in graph.nodes
        if any(
            port.contract == CONTRACT_MODEL
            for port in registry.get(node.operator).OUTPUTS
        )
    ]


def _servable(publishing: _Publishing) -> Publishable:
    """构建可服务表示并执行单行试算校验。Args: publishing。"""
    target_key = as_text(publishing.payload.get("target_key")) or None
    entry = entry_of(
        publishing.graph,
        publishing.records,
        publishing.served,
        target_key,
    )
    if entry is None:
        return _unservable(
            "这次运行没有留下逐步的列记录，早于本次升级——"
            "请重跑一遍这条流水线再发布",
            publishing.payload,
        )
    entry = _rule_entry(publishing, entry)
    steps = _steps_of(publishing, entry)
    refused = _refusal(publishing, steps, entry)
    if refused:
        return _unservable(refused, publishing.payload)
    serving = _serving_of(publishing, steps, entry)
    try:
        compiled = compile_model(serving, estimator=publishing.estimator)
    except OperatorError as error:
        return _unservable(f"可服务表示编译不出来：{error}", publishing.payload)
    moment = (
        smoke_moment(publishing.graph, publishing.records, publishing.served)
        if compiled.requires_timestamp
        else None
    )
    if compiled.requires_timestamp and moment is None:
        return _unservable(
            "这条链带时间特征，而这次运行的摘要里没有留下任何时刻，"
            "发布前那一次实跑做不了——请重跑一遍这条流水线再发布",
            publishing.payload,
        )
    try:
        compiled.predict([smoke_value_of(item) for item in entry], moment)
    except OperatorError as error:
        return _unservable(f"可服务表示校验没通过：{error}", publishing.payload)
    return _published(publishing, serving, steps, entry)


def _rule_entry(
    publishing: _Publishing, entry: tuple[EntryColumn, ...]
) -> tuple[EntryColumn, ...]:
    """直接规则入口只保留真正使用的计量列。Args: publishing, entry。"""
    if as_text(
        publishing.payload.get("task")
    ) != "rule_calculation" or publishing.served != [publishing.model_id]:
        return entry
    features = as_texts(publishing.payload.get("feature_keys"))
    return tuple(item for item in entry if item.key in features)


def _refusal(
    publishing: _Publishing,
    steps: list[dict[str, Any]],
    entry: tuple[EntryColumn, ...],
) -> str:
    """检查可服务链是否存在阻止发布的结构或列契约问题。

    Args: publishing, steps, entry。
    """
    if (
        as_text(publishing.payload.get("task")) == "rule_calculation"
        and len(steps) != 1
    ):
        return "规则计算不允许会改变计量值的前置推理步骤，请直接连接业务原值"
    starved = _starved_step(publishing.graph, steps, publishing.records)
    if starved:
        return starved
    mismatch = _column_mismatch(publishing, steps, entry)
    if mismatch:
        return mismatch
    features = as_texts(publishing.payload.get("feature_keys"))
    missing = sorted(
        set(features) - set(_model_expected(publishing, steps, entry))
    )
    if missing:
        return (
            f"推理链算不出模型要的这几列：{'、'.join(missing)}。"
            "请检查特征工程那几步的配置"
        )
    return ""


def _serving_of(
    publishing: _Publishing,
    steps: list[dict[str, Any]],
    entry: tuple[EntryColumn, ...],
) -> dict[str, Any]:
    """组装可服务表示。Args: publishing, steps, entry。"""
    return {
        "format_version": serving_format_for_steps(steps, entry=entry),
        "task": as_text(publishing.payload.get("task")),
        **serving_input_scope(
            publishing.graph, publishing.records, publishing.model_id, entry
        ),
        "steps": steps,
    }


def _published(
    publishing: _Publishing,
    serving: dict[str, Any],
    steps: list[dict[str, Any]],
    entry: tuple[EntryColumn, ...],
) -> Publishable:
    """生成可通过校验的模型发布结论。

    Args: publishing, serving, steps, entry。
    """
    target_key = as_text(publishing.payload.get("target_key")) or None
    task = as_text(publishing.payload.get("task"))
    return Publishable(
        is_servable=True,
        reason="",
        serving=serving,
        signature=build_schema(
            entry=[_as_meta(item) for item in entry],
            steps=steps,
            target=_target_meta(publishing, target_key),
            task=task,
            data_period=entry_data_period(
                publishing.graph, publishing.records, publishing.served
            ),
        ),
        feature_keys=tuple(as_texts(publishing.payload.get("feature_keys"))),
        entry_columns=entry,
        target_key=target_key,
        algo=as_text(publishing.payload.get("algo")),
        task=task,
        channel=as_text(publishing.payload.get("serving_channel"))
        or CHANNEL_JSON,
        artifact=as_dict(
            record_of(publishing.records, publishing.model_id).artifact
        ),
    )


def _served_nodes(graph: PipelineGraph, path: set[str]) -> list[str]:
    """按拓扑序筛选推理阶段需执行的节点标识。Args: graph, path。"""
    nodes = graph.node_by_id()
    return [
        node_id
        for node_id in topological_order(graph)
        if node_id in path
        and registry.get(nodes[node_id].operator).ENABLED_IN_SERVING
    ]


def _steps_of(
    publishing: _Publishing, entry: tuple[EntryColumn, ...]
) -> list[dict[str, Any]]:
    """构建推理链各步骤的配置、拟合参数与列契约。Args: publishing, entry。"""
    nodes = publishing.graph.node_by_id()
    target_key = as_text(publishing.payload.get("target_key")) or None
    steps: list[dict[str, Any]] = []
    flowed: list[str] | None = [item.key for item in entry]
    for node_id in publishing.served:
        record = record_of(publishing.records, node_id)
        produced = without_target(
            frame_columns_of(record, "outputs", "frame"), target_key
        )
        step_config = _serving_step_config(
            nodes[node_id].operator,
            dict(nodes[node_id].config),
            target_key,
        )
        if step_config is None:
            flowed = produced if produced is not None else flowed
            continue
        expected = _expected_of(publishing, node_id, flowed, entry)
        steps.append(
            {
                "node_id": node_id,
                "operator": nodes[node_id].operator,
                "config": step_config,
                "fitted": _fitted_of(
                    publishing.records,
                    node_id,
                    node_id == publishing.model_id,
                    publishing.payload,
                ),
                "expected_input_columns": expected or [],
                "produced_columns": produced or [],
            }
        )
        flowed = produced if produced is not None else flowed
    return steps


def _serving_step_config(
    operator_code: str,
    config: dict[str, Any],
    target_key: str | None,
) -> dict[str, Any] | None:
    """移除推理步骤配置中不存在的目标列引用。

    Args: operator_code, config, target_key。
    """
    if operator_code != "cast_type" or target_key is None:
        return config
    raw_columns = as_texts(config.get("columns"))
    if target_key not in raw_columns:
        return config
    remaining = [col for col in raw_columns if col != target_key]
    if not remaining:
        return None
    return {**config, "columns": remaining}


def _expected_of(
    publishing: _Publishing,
    node_id: str,
    flowed: list[str] | None,
    entry: tuple[EntryColumn, ...],
) -> list[str] | None:
    """确定指定推理步骤期望看到的输入列名。

    Args: publishing, node_id, flowed, entry。
    """
    operator = registry.get(publishing.graph.node_by_id()[node_id].operator)
    if issubclass(operator, PredictionPostprocess):
        return [PREDICTION_KEY]
    if as_text(
        publishing.payload.get("task")
    ) == "rule_calculation" and publishing.served == [publishing.model_id]:
        return [item.key for item in entry]
    return _seen_by(
        record_of(publishing.records, node_id),
        flowed,
        as_text(publishing.payload.get("target_key")) or None,
    )


def _seen_by(
    record: NodeRecord, flowed: list[str] | None, target_key: str | None
) -> list[str] | None:
    """读取节点训练时实际接收到的非目标输入列名。

    Args: record, flowed, target_key。
    """
    seen = without_target(
        frame_columns_of(record, "inputs", "frame"), target_key
    )
    if seen is not None:
        return seen
    trained = without_target(
        frame_columns_of(record, "inputs", "train"), target_key
    )
    if trained is not None:
        return trained
    return flowed


def _column_mismatch(
    publishing: _Publishing,
    steps: list[dict[str, Any]],
    entry: tuple[EntryColumn, ...],
) -> str:
    """校验推理链相邻步骤的输入输出列契约是否连续。

    Args: publishing, steps, entry。
    """
    nodes = publishing.graph.node_by_id()
    current = [item.key for item in entry]
    for step in steps:
        node_id = as_text(step["node_id"])
        operator = registry.get(nodes[node_id].operator)
        if issubclass(operator, PredictionPostprocess):
            continue
        expected = as_texts(step.get("expected_input_columns"))
        if expected and expected != current:
            return (
                f"步骤「{operator.NAME}」训练时看到的列与上游可服务步骤产出不一致，"
                "请检查是否在可服务步骤之后放置了不参与推理的列筛选或改列算子"
            )
        if node_id == publishing.model_id:
            break
        produced = as_texts(step.get("produced_columns"))
        if produced:
            current = produced
    return ""


def _model_expected(
    publishing: _Publishing,
    steps: list[dict[str, Any]],
    entry: tuple[EntryColumn, ...],
) -> list[str]:
    """获取建模步骤期望接收的输入列名。Args: publishing, steps, entry。"""
    for step in steps:
        if step["node_id"] == publishing.model_id:
            return as_texts(step["expected_input_columns"])
    return [item.key for item in entry]


def _fitted_of(
    records: dict[str, NodeRecord],
    node_id: str,
    is_model: bool,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """读取指定推理步骤的拟合参数。

    Args: records, node_id, is_model, payload。
    """
    recorded = record_of(records, node_id).fitted
    if recorded is not None:
        return as_dict(recorded)
    return as_dict(payload.get("fitted")) if is_model else {}


def _starved_step(
    graph: PipelineGraph,
    steps: list[dict[str, Any]],
    records: dict[str, NodeRecord],
) -> str:
    """检查是否存在缺少必需拟合参数的推理步骤。Args: graph, steps, records。"""
    nodes = graph.node_by_id()
    for step in steps:
        node_id = as_text(step["node_id"])
        operator, config = registry.build(
            nodes[node_id].operator, nodes[node_id].config
        )
        is_empty_fit = (
            operator.accepts_empty_fit(config)
            and record_of(records, node_id).fitted is not None
        )
        if operator.REQUIRES_FIT and not step["fitted"] and not is_empty_fit:
            return (
                f"步骤「{operator.NAME}」没有可用的拟合参数。"
                "推理时它会拿单行重新拟合，算出来的数与训练结果无关，"
                "故不可上线——请重跑一遍这条流水线再发布；"
                "重跑后仍是空的，说明这一步的列全被跳过了，请去掉它或改配置"
            )
    return ""


def _as_meta(item: EntryColumn) -> dict[str, Any]:
    """将入口列转换为模型签名所需的元数据字典。Args: item。"""
    return {
        "key": item.key,
        "label": item.label,
        "unit": item.unit,
        "dtype": item.dtype,
        "stats": dict(item.stats),
    }


def _target_meta(
    publishing: _Publishing, target_key: str | None
) -> dict[str, Any]:
    """提取目标列的签名元数据。Args: publishing, target_key。"""
    if as_text(publishing.payload.get("task")) == "rule_calculation":
        return {
            "key": "results",
            "label": "规则计算结果",
            "dtype": "object",
            "unit": "",
        }
    if target_key is None:
        return {
            "key": "anomaly_score",
            "label": "异常分数",
            "unit": "",
            "dtype": DTYPE_NUMBER,
        }
    if not publishing.served:
        return {"key": target_key}
    stat = entry_meta(
        publishing.graph, publishing.records, publishing.served[0]
    ).get(target_key, {})
    return {
        "key": target_key,
        "label": as_text(stat.get("name")) or target_key,
        "unit": as_text(stat.get("unit")),
        "dtype": as_text(stat.get("dtype")) or DTYPE_NUMBER,
    }


def _unservable(
    reason: str, payload: dict[str, Any] | None = None
) -> Publishable:
    """构造不可发布的检查结论。Args: reason, payload。"""
    model = payload or {}
    channel = as_text(model.get("serving_channel"))
    return Publishable(
        is_servable=False,
        reason=reason,
        serving={},
        feature_keys=tuple(as_texts(model.get("feature_keys"))),
        target_key=as_text(model.get("target_key")) or None,
        algo=as_text(model.get("algo")),
        task=as_text(model.get("task")),
        channel=(
            channel
            if channel in (CHANNEL_JSON, CHANNEL_BINARY)
            else CHANNEL_JSON
        ),
    )


async def require_version(
    session: AsyncSession, version_id: uuid.UUID
) -> ModelVersion:
    """获取指定模型版本，不存在时报错。Args: session, version_id。"""
    row = await model_version_crud.get(session, version_id)
    if row is None:
        raise ModelVersionNotFound("模型版本不存在")
    return row


async def require_publishable_run(
    session: AsyncSession,
    run_id: uuid.UUID,
    *,
    should_check_existing: bool = True,
) -> Any:
    """获取成功且尚未发布的运行记录。

    Args: session, run_id, should_check_existing。
    """
    run = await run_crud.get(session, run_id)
    if run is None or run.status != "succeeded":
        raise RunNotPublishable("只有成功跑完的运行才能发布成模型版本")
    if (
        should_check_existing
        and await model_version_crud.get_by_run(session, run.id) is not None
    ):
        raise RunAlreadyPublished("这次运行已经发布过一个版本了")
    return run


def graph_of_run(run: Any) -> PipelineGraph:
    """解析运行记录中冻结的计算图快照。Args: run。"""
    return presenters.graph_of(run.graph_snapshot)

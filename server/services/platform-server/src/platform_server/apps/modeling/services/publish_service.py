"""把一次成功运行发布成一个不可变的模型版本。

⚠ 可服务性必须**显式、可测、界面可见**：参考实现的同类问题表现为推理时
warning 一句就跳过，用户完全不知道自己上线了一个永远返回空的模型
（docs/MODELING_DESIGN.md D9）。
"""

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
    """发布一次运行要的一整包。打成一包是因为形参上限是 5。"""

    graph: PipelineGraph
    records: dict[str, NodeRecord]
    #: 推理时还要跑的那些节点，按训练时的拓扑序
    served: list[str]
    model_id: str
    #: 建模那一步的结果摘要
    payload: dict[str, Any]
    #: 通道 B 的模型本体；纯 JSON 的模型是 `None`
    estimator: object | None = None


@dataclass(frozen=True)
class Publishable:
    """一次运行能不能发布，以及发布出来会是什么样。"""

    is_servable: bool
    reason: str
    serving: dict[str, Any]
    feature_keys: tuple[str, ...]
    target_key: str | None
    algo: str
    task: str
    channel: str
    entry_columns: tuple[EntryColumn, ...] = ()
    #: 模型签名（面向人与第三方的说明）。不可服务时是空字典
    signature: dict[str, Any] = field(default_factory=dict[str, Any])
    #: 通道 B 的产物元信息；通道 A 是空字典
    artifact: dict[str, Any] = field(default_factory=dict[str, Any])


def inspect_run(
    graph: PipelineGraph,
    records: dict[str, NodeRecord],
    estimator: object | None = None,
) -> Publishable:
    """扫一遍图与结果，判这次运行能不能发布。

    ⚠ 判据是**流水线的形状**加**算子的声明**，不是「跑通了没有」：跑通只说明
    训练没报错，与「这套东西在单行上算不算得出来」是两回事（§7.6）。
    ⚠ `estimator` 是通道 B 那份已经从对象存储加载回来的模型本体：发布前那一次
    实跑要拿它真算一行，光有一份产物元信息证明不了那些字节还读得回来（D10）。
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
    """这个模型的拟合结果**存不存得住**；存得住给空串。

    ⚠ 通道 B 判的是「产物在不在」而不是「`fitted` 空不空」：树模型的 `fitted`
    本来就只有一份列序，按空不空判会把每一个树模型都拒在门外（D9）。
    Args: publishing。
    """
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
    """建模那一步的产物元信息；纯 JSON 的模型给空字典。

    ⚠ 发布那一侧要在 `inspect_run` **之前**问这一句：通道 B 的实跑得先把字节
    从对象存储读回来，而读不读得回来正是那次实跑要验的东西。
    Args: graph, records。
    """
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
    """拼出可服务表示，并当场**实跑一行**验证它真的算得出来。

    ⚠ 发布时就跑：常量列、缺参数这类问题若留到推理期才炸，就成了「模型训出来
    了、上线才发现用不了」（§7.3）。⚠ 只编译不够——编译只看形状，缺参数的那一步
    编译得过、跑起来才抛。
    Args: publishing。
    """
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
    """不该上线的两条硬理由；都过得去就给空串。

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
    """一条可上线的结论。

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
    """推理时还要跑的那些节点，按训练时的拓扑序。

    Args: graph, path。
    """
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
    """推理链上的每一步：参数、拟合值，以及它**真正**会看到什么列。

    ⚠ `fitted` 与用户配置 `config` **并列**而不是混在一起：混在一起之后，
    推理时要先把私有键剔出去才构造得出配置。
    ⚠ 期望列取自**训练时实际流过的列**去掉目标列，不按算子的静态声明推：
    独热这类算子产出哪几列取决于数据里有哪些类目，静态推不出来，而推不出来时
    退化成「不断言」正是这道闸存在的理由（D3）。
    Args: publishing, entry。
    """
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
    """剔除推理帧中不存在的目标列引用；仅转换目标列的无拟合步骤直接省略。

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
    """这一步推理时该看到的列，三种步骤各有各的来源。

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
    """这一步在推理时会看到哪些列。

    ⚠ 建模那一步的输入端口叫 `train`，优先读它训练时实际看到的列而不是直接沿用
    上一步流出来的列，避免跳过的非可服务改列步骤把列契约错位静默掩盖。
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
    """检查推理链相邻步骤的列契约是否连续，拦截被跳过的非可服务改列步骤。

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
    """建模那一步会看到的列。

    ⚠ 按节点找而不是取最后一步：后处理排在模型之后，最后一步看到的是预测值。
    Args: publishing, steps, entry。
    """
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
    """这一步学到的参数。节点记录上那份优先，摘要里那份只作旧运行的回落。

    ⚠ 建模那一步**不能只看摘要**：通道 B 的模型描述里 `fitted` 是刻意空着的
    （模型本体在产物里），而列序只在节点记录上。只看摘要的表现是每一个树模型
    都被「该带参数的一步空着」那道闸拒在门外（D9）。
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
    """有没有哪一步该带参数却是空的；有就给一句人话，没有就给空串。

    ⚠ 这是**必须拦下**的一条：空参数不会报错，它会让那一步在推理时拿请求里的
    单行重新拟合，算出一个与线上模型毫无关系的数（缺陷 A）。
    ⚠ 空参数只在按这份参数确实合法、且节点记录上**确实记过**一份（哪怕是空
    的）时放行：没有记录的老运行仍然拦下。
    Args: graph, steps, records。
    """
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
    """入口列摊成模型签名生成器吃的形状。

    Args: item。
    """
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
    """目标列的类型、显示名与单位；取数摘要里没有就只留 key。

    Args: publishing, target_key。
    """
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
    """取模型版本，取不到即 404。

    Args: session, version_id。
    """
    row = await model_version_crud.get(session, version_id)
    if row is None:
        raise ModelVersionNotFound("模型版本不存在")
    return row


async def require_publishable_run(
    session: AsyncSession, run_id: uuid.UUID
) -> Any:
    """取一次可发布的运行：必须成功、且还没发布过。

    Args: session, run_id。
    """
    run = await run_crud.get(session, run_id)
    if run is None or run.status != "succeeded":
        raise RunNotPublishable("只有成功跑完的运行才能发布成模型版本")
    if await model_version_crud.get_by_run(session, run.id) is not None:
        raise RunAlreadyPublished("这次运行已经发布过一个版本了")
    return run


def graph_of_run(run: Any) -> PipelineGraph:
    """一次运行当时那份图。

    Args: run。
    """
    return presenters.graph_of(run.graph_snapshot)

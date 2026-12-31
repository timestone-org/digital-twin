"""按拓扑序执行建模计算图并汇总逐节点状态与结果摘要。"""

import time
import traceback
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Protocol

from platform_server.apps.modeling.operators import (
    CONTRACT_MODEL,
    PREFETCHED_KEY,
    Frame,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.protocols import NodeRunStatus, RunStatus
from platform_server.apps.modeling.schemas.graph import GraphNode, PipelineGraph
from platform_server.apps.modeling.services import preview as preview_service
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
    SealedArtifact,
)
from platform_server.apps.modeling.services.graph_walk import (
    split_plan_of,
    topological_order,
)
from platform_server.apps.modeling.services.node_task import (
    NodePayload,
    NodeResult,
)
from platform_server.apps.modeling.services.post_split_fit import (
    FitReuse,
    plan_fit_reuse,
)

MAX_ERROR_TEXT = 8 * 1024  # 节点错误文本截断长度上限
TIMEOUT_REASON = "这一步超过了单节点时限被掐断"  # 单节点超时提示语


class NodeRunner(Protocol):
    """定义单个算子节点的异步执行器契约。"""

    async def run(self, payload: NodePayload) -> NodeResult:
        """执行单个算子节点任务。Args: payload。"""
        ...


@dataclass(frozen=True)
class NodeOutcome:
    """单个节点执行完成后生成的持久化结果。"""

    node_id: str
    operator: str
    alias: str
    ordinal: int
    status: NodeRunStatus
    duration_ms: int = 0
    error_text: str = ""
    preview: dict[str, dict[str, Any]] = field(
        default_factory=dict[str, dict[str, Any]]
    )
    is_preview_truncated: bool = False
    fitted: dict[str, Any] | None = None
    io: dict[str, dict[str, list[str]]] = field(
        default_factory=dict[str, dict[str, list[str]]]
    )
    artifact: SealedArtifact | None = None
    report: dict[str, Any] | None = None
    frames: dict[str, Frame] = field(default_factory=dict[str, Frame])


@dataclass(frozen=True)
class RunOutcome:
    """一次运行的终态与逐节点记录。"""

    status: RunStatus
    nodes: tuple[NodeOutcome, ...]
    row_count: int | None = None
    is_source_truncated: bool = False
    error_text: str = ""


@dataclass(frozen=True)
class Sources:
    """取数阶段的产出：取到的帧，与取不到的那些节点各自的原因。"""

    frames: dict[str, Frame]
    failures: dict[str, str] = field(default_factory=dict[str, str])


@dataclass(frozen=True)
class Execution:
    """单次计算图执行所需的协作对象与参数。"""

    sources: Sources
    tz_offset_minutes: int
    runner: NodeRunner
    should_cancel: Callable[[], Awaitable[bool]]
    on_node_finished: Callable[[NodeOutcome], Awaitable[None]]
    business_timezone: str | None = None


@dataclass
class _Context:
    """逐端口纯数据及独立传递的已封存模型产物。"""

    ports: dict[tuple[str, str], Any] = field(
        default_factory=dict[tuple[str, str], Any]
    )
    artifacts: dict[str, SealedArtifact] = field(
        default_factory=dict[str, SealedArtifact]
    )
    fitted: dict[str, dict[str, Any]] = field(
        default_factory=dict[str, dict[str, Any]]
    )


async def execute_graph(
    graph: PipelineGraph, *, execution: Execution
) -> RunOutcome:
    """按拓扑序执行整张计算图并返回运行结果。Args: graph, execution。"""
    nodes = graph.node_by_id()
    reuse = plan_fit_reuse(graph)
    order = topological_order(graph, precedes=reuse.sources)
    context = _Context()
    outcomes: list[NodeOutcome] = []
    budgets = _Budgets(
        previews=_Budget(), reports=report_budget.RunReportBudget()
    )
    for ordinal, node_id in enumerate(order):
        if await execution.should_cancel():
            skipped = _skipped(order[ordinal:], nodes, ordinal)
            await _persist_all(execution, skipped)
            return _cancelled(outcomes + skipped, context)
        outcome = await _run_one(
            nodes[node_id],
            _setting_of(graph, nodes, ordinal, execution, reuse),
            context,
            budgets,
        )
        outcomes.append(outcome)
        await execution.on_node_finished(outcome)
        if outcome.status == "failed":
            skipped = _skipped(order[ordinal + 1 :], nodes, ordinal + 1)
            await _persist_all(execution, skipped)
            return _failed(outcomes + skipped, outcome, context)
    if await execution.should_cancel():
        return _cancelled(outcomes, context)
    return _succeeded(outcomes, context)


async def _persist_all(
    execution: Execution, outcomes: list[NodeOutcome]
) -> None:
    """逐条持久化一批节点执行结果。Args: execution, outcomes。"""
    for item in outcomes:
        await execution.on_node_finished(item)


@dataclass(frozen=True)
class _Setting:
    """跑一个节点要的上下文。"""

    graph: PipelineGraph
    nodes: dict[str, GraphNode]
    ordinal: int
    execution: Execution
    fit_reuse: FitReuse


def _setting_of(
    graph: PipelineGraph,
    nodes: dict[str, GraphNode],
    ordinal: int,
    execution: Execution,
    fit_reuse: FitReuse,
) -> _Setting:
    """构造单节点执行所需的上下文配置。

    Args: graph, nodes, ordinal, execution, fit_reuse。
    """
    return _Setting(
        graph=graph,
        nodes=nodes,
        ordinal=ordinal,
        execution=execution,
        fit_reuse=fit_reuse,
    )


# 超预算时不降级为占位桩的摘要类型
_UNBUDGETED_KINDS = (preview_service.KIND_MODEL, preview_service.KIND_METRICS)


class _Budget:
    """维护单次运行中全部预览摘要的累计字节预算。"""

    def __init__(self) -> None:
        """初始化运行级摘要预算计数器。"""
        self._used = 0

    def take(
        self, previews: dict[str, preview_service.PreparedPreview]
    ) -> tuple[dict[str, dict[str, Any]], bool]:
        """扣减节点各端口摘要预算并返回保留摘要与截断标记。Args: previews。"""
        kept: dict[str, dict[str, Any]] = {}
        truncated = False
        for port, prepared in previews.items():
            fitted = prepared.content
            size = prepared.size_bytes
            if (
                self._used + size > preview_service.RUN_PREVIEW_MAX_BYTES
                and fitted.get("kind") not in _UNBUDGETED_KINDS
            ):
                kept[port] = {
                    "kind": fitted.get("kind", "unknown"),
                    "note": "本次运行的结果摘要已用满预算",
                }
                if fitted.get("kind") == preview_service.KIND_FRAME:
                    kept[port]["data_period"] = fitted.get("data_period")
                truncated = True
                continue
            kept[port] = fitted
            truncated = truncated or prepared.is_truncated
            self._used += size
        return kept, truncated


@dataclass(frozen=True)
class _Budgets:
    """汇总单次运行中摘要与报告两项独立字节预算。"""

    previews: _Budget
    reports: report_budget.RunReportBudget


async def _run_one(
    node: GraphNode,
    setting: _Setting,
    context: _Context,
    budgets: "_Budgets",
) -> NodeOutcome:
    """执行单个节点并汇总结果、摘要与报告。

    Args: node, setting, context, budgets。
    """
    started = time.monotonic()
    failure = setting.execution.sources.failures.get(node.id)
    if failure is not None:
        return _node_failed(node, setting, started, failure)
    try:
        result = await _run_node(node, setting, context)
    except (OperatorError, ArtifactRejected) as error:
        return _node_failed(node, setting, started, str(error))
    except TimeoutError:
        return _node_failed(node, setting, started, TIMEOUT_REASON)
    except Exception:
        return _node_failed(node, setting, started, traceback.format_exc())
    _remember_result(node.id, result, context)
    previews, truncated = budgets.previews.take(result.previews)
    return NodeOutcome(
        node_id=node.id,
        operator=node.operator,
        alias=node.alias,
        ordinal=setting.ordinal,
        status="succeeded",
        duration_ms=_elapsed(started),
        preview=previews,
        is_preview_truncated=truncated,
        fitted=result.fitted,
        io=result.io,
        report=budgets.reports.take(report_budget.fit_report(result.report)),
        artifact=result.artifact,
        frames={
            port: value
            for port, value in result.outputs.items()
            if isinstance(value, Frame)
        },
    )


def _remember_result(
    node_id: str, result: NodeResult, context: _Context
) -> None:
    """记录节点输出、封存工件与拟合参数。Args: node_id, result, context。"""
    for port, payload in result.outputs.items():
        context.ports[(node_id, port)] = payload
    if result.artifact is not None:
        context.artifacts[node_id] = result.artifact
    if result.fitted is not None:
        context.fitted[node_id] = result.fitted


async def _run_node(
    node: GraphNode,
    setting: _Setting,
    context: _Context,
) -> NodeResult:
    """调用注入的节点执行器运行指定算子。Args: node, setting, context。"""
    registry.get(node.operator)
    execution = setting.execution
    return await execution.runner.run(
        NodePayload(
            operator=node.operator,
            config=dict(node.config),
            inputs=_inputs_of(node, setting, context),
            tz_offset_minutes=execution.tz_offset_minutes,
            business_timezone=execution.business_timezone,
            split_plan=split_plan_of(setting.graph, setting.nodes, node.id),
            model_artifact=_input_artifact(node, setting, context),
            fitted=_training_fit(
                setting.fit_reuse.source_for(node.id), context
            ),
        )
    )


def _training_fit(
    source: str | None, context: _Context
) -> dict[str, Any] | None:
    """读取待复用的上游训练节点拟合参数。Args: source, context。"""
    if source is None:
        return None
    fitted = context.fitted.get(source)
    if fitted is None:
        raise OperatorError("测试分支对应的训练算子没有产出拟合参数")
    return fitted


def _input_artifact(
    node: GraphNode, setting: _Setting, context: _Context
) -> SealedArtifact | None:
    """获取节点上游模型输入边对应的封存工件。Args: node, setting, context。"""
    operator = registry.get(node.operator)
    if not operator.REQUIRES_MODEL_ARTIFACT:
        return None
    model_ports = {
        port.name for port in operator.INPUTS if port.contract == CONTRACT_MODEL
    }
    for edge in setting.graph.edges:
        if edge.to_node == node.id and edge.to_port in model_ports:
            return context.artifacts.get(edge.from_node)
    return None


def _inputs_of(
    node: GraphNode,
    setting: _Setting,
    context: _Context,
) -> dict[str, Any]:
    """按图连线收集指定节点的输入端口数据。Args: node, setting, context。"""
    inputs: dict[str, Any] = {}
    prefetched = setting.execution.sources.frames.get(node.id)
    if prefetched is not None:
        inputs[PREFETCHED_KEY] = prefetched
    for edge in setting.graph.edges:
        if edge.to_node != node.id:
            continue
        key = (edge.from_node, edge.from_port)
        if key not in context.ports:
            raise OperatorError("上游这一步没有产出可用的数据")
        inputs[edge.to_port] = context.ports[key]
    return inputs


def _node_failed(
    node: GraphNode, setting: _Setting, started: float, text: str
) -> NodeOutcome:
    """构造失败状态的节点执行结果。Args: node, setting, started, text。"""
    return NodeOutcome(
        node_id=node.id,
        operator=node.operator,
        alias=node.alias,
        ordinal=setting.ordinal,
        status="failed",
        duration_ms=_elapsed(started),
        error_text=text[:MAX_ERROR_TEXT],
    )


def _skipped(
    remaining: list[str], nodes: dict[str, GraphNode], first: int
) -> list[NodeOutcome]:
    """为未执行的后续节点生成跳过结果列表。Args: remaining, nodes, first。"""
    return [
        NodeOutcome(
            node_id=node_id,
            operator=nodes[node_id].operator,
            alias=nodes[node_id].alias,
            ordinal=first + index,
            status="skipped",
        )
        for index, node_id in enumerate(remaining)
    ]


def _failed(
    outcomes: list[NodeOutcome],
    failure: NodeOutcome,
    context: _Context,
) -> RunOutcome:
    """构造失败状态的运行结果。Args: outcomes, failure, context。"""
    return RunOutcome(
        status="failed",
        nodes=tuple(outcomes),
        error_text=failure.error_text[:MAX_ERROR_TEXT],
        **_source_facts(context),
    )


def _cancelled(outcomes: list[NodeOutcome], context: _Context) -> RunOutcome:
    """构造已取消状态的运行结果。Args: outcomes, context。"""
    return RunOutcome(
        status="cancelled", nodes=tuple(outcomes), **_source_facts(context)
    )


def _succeeded(outcomes: list[NodeOutcome], context: _Context) -> RunOutcome:
    """构造成功状态的运行结果。Args: outcomes, context。"""
    return RunOutcome(
        status="succeeded",
        nodes=tuple(outcomes),
        **_source_facts(context),
    )


def _source_facts(context: _Context) -> dict[str, Any]:
    """汇总来源数据帧的最大行数与截断标记。Args: context。"""
    frames = [
        value
        for value in context.ports.values()
        if isinstance(value, Frame)
        and (
            value.provenance.table_codes
            or value.provenance.observed_until is not None
        )
    ]
    if not frames:
        return {"row_count": None, "is_source_truncated": False}
    return {
        "row_count": max(frame.row_count for frame in frames),
        "is_source_truncated": any(
            frame.provenance.is_truncated for frame in frames
        ),
    }


def _elapsed(started: float) -> int:
    """计算自起始单调时间以来经过的毫秒数。Args: started。"""
    return int((time.monotonic() - started) * 1000)

"""建模测试公共辅助工具，提供线性样本帧、管线图构造与假执行器。"""

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import cast

from platform_server.apps.modeling.operators import (
    CellValue,
    Frame,
    FrameColumn,
    Provenance,
)
from platform_server.apps.modeling.operators.reporting import (
    NOTE_ALERT,
    NOTE_HINT,
    NoteLevel,
    ReportBlock,
)
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services.node_task import (
    NodePayload,
    NodeResult,
    run_node_payload,
)
from platform_server.apps.modeling.services.run_executor import (
    Execution,
    NodeOutcome,
    NodeRunner,
    Sources,
)

SLOPE_TEMP = 2.0  # 温度项线性系数
SLOPE_LOAD = 3.0  # 负荷项线性系数
INTERCEPT = 5.0  # 线性关系截距
STEP_MS = 3_600_000  # 样本时间步长毫秒数
START_MS = 1_754_380_800_000  # 样本起始 UTC 毫秒时间戳

COLUMNS = (  # 线性测试帧列定义
    FrameColumn(key="温度", name="环境温度", dtype="number", unit="℃"),
    FrameColumn(key="负荷", name="瞬时负荷", dtype="number"),
    FrameColumn(key="能耗", name="能耗", dtype="number"),
)


def linear_frame(rows: int = 200) -> Frame:
    """一份严格线性的帧。

    Args: rows。
    """
    matrix: list[tuple[CellValue, ...]] = []
    for index in range(rows):
        temperature = 20.0 + (index % 13) * 0.7
        load = 400.0 + (index % 7) * 15.0
        matrix.append(
            (
                temperature,
                load,
                SLOPE_TEMP * temperature + SLOPE_LOAD * load + INTERCEPT,
            )
        )
    return Frame(
        columns=COLUMNS,
        rows=tuple(matrix),
        index=tuple(START_MS + index * STEP_MS for index in range(rows)),
        provenance=Provenance(
            table_codes=("energy_h",),
            since=datetime.fromtimestamp(START_MS / 1000, UTC),
        ),
    )


def with_hole(frame: Frame, *, row: int, key: str) -> Frame:
    """在某一行某一列上挖一个空值。

    Args: frame, row, key。
    """
    position = frame.position_of(key)
    holed = list(frame.rows)
    cells = list(holed[row])
    cells[position] = None
    holed[row] = tuple(cells)
    return Frame(
        columns=frame.columns,
        rows=tuple(holed),
        index=frame.index,
        index_name=frame.index_name,
        provenance=frame.provenance,
    )


def hints_of(block: ReportBlock) -> list[str]:
    """一块上收进小问号的那几句口径说明。

    Args: block。
    """
    return _texts_of(block, NOTE_HINT)


def alerts_of(block: ReportBlock) -> list[str]:
    """一块上必须整条摆出来的那几句告警。

    Args: block。
    """
    return _texts_of(block, NOTE_ALERT)


def _texts_of(block: ReportBlock, level: NoteLevel) -> list[str]:
    """提取报告块中指定级别的提示文本。Args: block, level。"""
    notes: Sequence[Mapping[str, str]] = block.payload.get("notes") or ()
    return [note["text"] for note in notes if note["level"] == level]


def node(node_id: str, operator: str, **config: object) -> GraphNode:
    """造一个节点。

    Args: node_id, operator, config。
    """
    return GraphNode(id=node_id, operator=operator, config=dict(config))


def linear_graph() -> PipelineGraph:
    """构造包含线性回归闭环节点的示例管线图。"""
    return PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node("f", "fill_missing"),
            node("z", "standardize"),
            node("p", "split_dataset", target_column="能耗"),
            node("m", "linear_regression"),
            node("e", "regression_metrics"),
        ],
        edges=[
            edge("e1", "s", "frame", "f", "frame"),
            edge("e2", "f", "frame", "z", "frame"),
            edge("e3", "z", "frame", "p", "frame"),
            edge("e4", "p", "train", "m", "train"),
            edge("e5", "p", "test", "m", "test"),
            edge("e6", "m", "scored", "e", "scored"),
        ],
    )


def edge(
    edge_id: str, source: str, out_port: str, target: str, in_port: str
) -> GraphEdge:
    """构造管线图连线。Args: edge_id, source, out_port, target, in_port。"""
    return GraphEdge(
        id=edge_id,
        from_node=source,
        from_port=out_port,
        to_node=target,
        to_port=in_port,
    )


class DirectRunner:
    """直接执行算子并记录调用历史的测试执行器。"""

    def __init__(self) -> None:
        """初始化算子调用记录列表。"""
        self.calls: list[str] = []

    async def run(self, payload: NodePayload) -> NodeResult:
        """就地跑一个算子。

        Args: payload。
        """
        self.calls.append(payload.operator)
        return run_node_payload(payload)


class BoomRunner:
    """指定算子上抛指定异常的假跑法，用来验失败即停与超时。"""

    def __init__(self, *, on: str, error: Exception) -> None:
        """初始化失败触发算子与异常。Args: on, error。"""
        self._on = on
        self._error = error
        self._direct = DirectRunner()

    async def run(self, payload: NodePayload) -> NodeResult:
        """撞上目标算子就抛，其余照跑。

        Args: payload。
        """
        if payload.operator == self._on:
            raise self._error
        return await self._direct.run(payload)


def execution_of(
    runner: object,
    *,
    frames: dict[str, Frame] | None = None,
    failures: dict[str, str] | None = None,
    cancel_after: int | None = None,
) -> Execution:
    """拼一份执行上下文。`cancel_after` 表示第几个节点边界开始说「已取消」。

    Args: runner, frames, failures, cancel_after。
    """
    seen = {"count": 0}

    async def should_cancel() -> bool:
        """按已检查次数判断是否触发取消信号。"""
        seen["count"] += 1
        return cancel_after is not None and seen["count"] > cancel_after

    async def on_node_finished(node: NodeOutcome) -> None:
        """记录已完成的节点结果。Args: node。"""
        persisted.append(node)

    persisted: list[NodeOutcome] = []
    execution = Execution(
        sources=Sources(frames=frames or {}, failures=failures or {}),
        tz_offset_minutes=480,
        runner=cast("NodeRunner", runner),
        should_cancel=should_cancel,
        on_node_finished=on_node_finished,
    )
    PERSISTED[id(execution)] = persisted
    return execution


PERSISTED: dict[int, list[NodeOutcome]] = {}  # 各执行上下文已落库的节点记录

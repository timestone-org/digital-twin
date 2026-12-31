"""流水线执行引擎的正常执行、失败即停、节点边界取消与逐节点落库测试。"""

import json

import pytest

from platform_server.apps.modeling.operators import Frame, FrameColumn
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    PipelineGraph,
)
from platform_server.apps.modeling.services.preview import (
    RUN_PREVIEW_MAX_BYTES,
)
from platform_server.apps.modeling.services.run_executor import (
    TIMEOUT_REASON,
    NodeOutcome,
    RunOutcome,
    execute_graph,
)
from unit.modeling_fakes import (
    INTERCEPT,
    PERSISTED,
    SLOPE_LOAD,
    SLOPE_TEMP,
    BoomRunner,
    DirectRunner,
    execution_of,
    linear_frame,
    linear_graph,
    node,
)


async def run_linear(rows: int = 200) -> RunOutcome:
    """运行最小线性流水线并返回执行结果。Args: rows。"""
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(rows)})
    return await execute_graph(linear_graph(), execution=execution)


async def test_the_minimal_pipeline_runs_end_to_end() -> None:
    """验证最小流水线全部节点执行成功且输出摘要。"""
    outcome = await run_linear()
    assert outcome.status == "succeeded"
    assert [item.status for item in outcome.nodes] == ["succeeded"] * 6
    assert all(item.preview for item in outcome.nodes)


async def test_every_node_is_persisted_as_it_finishes() -> None:
    """验证每个节点完成后均会被持久化记录。"""
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(50)})
    await execute_graph(linear_graph(), execution=execution)
    assert len(PERSISTED[id(execution)]) == 6


async def test_the_run_reports_the_source_facts() -> None:
    """验证运行结果如实上报源数据行数与截断标记。"""
    outcome = await run_linear(150)
    assert outcome.row_count == 150
    assert outcome.is_source_truncated is False


async def test_previews_are_dispatched_by_kind() -> None:
    """验证各端口摘要均携带对应的类型标识。"""
    kinds = {
        port: preview["kind"]
        for item in (await run_linear(50)).nodes
        for port, preview in item.preview.items()
    }
    assert kinds["frame"] == "frame"
    assert kinds["model"] == "model"
    assert kinds["metrics"] == "metrics"


async def test_the_model_preview_carries_the_true_coefficients() -> None:
    """验证模型摘要包含与造数参数一致的回归系数与截距。"""
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(100)})
    outcome = await execute_graph(_without_standardize(), execution=execution)
    fitted = _preview_of(outcome, "linear_regression", "model")["fitted"]
    assert fitted["coef"]["温度"] == pytest.approx(SLOPE_TEMP)
    assert fitted["coef"]["负荷"] == pytest.approx(SLOPE_LOAD)
    assert fitted["intercept"] == pytest.approx(INTERCEPT)


async def test_every_fitting_step_hands_back_what_it_learned() -> None:
    """验证带拟合算子返回拟合参数，非拟合算子返回空值。"""
    outcome = await run_linear(100)
    fills = _node_of(outcome, "fill_missing").fitted or {}
    scales = _node_of(outcome, "standardize").fitted or {}
    assert sorted(fills) == ["温度", "负荷"]
    assert sorted(scales) == ["温度", "负荷"]
    assert all(item["scale"] > 0 for item in scales.values()), scales
    assert _node_of(outcome, "split_dataset").fitted is None


async def test_each_step_records_the_columns_it_actually_saw() -> None:
    """验证各节点记录实际输入与输出端口的列名列表。"""
    outcome = await run_linear(100)
    standardize = _node_of(outcome, "standardize").io
    assert standardize["inputs"]["frame"] == ["温度", "负荷", "能耗"]
    assert standardize["outputs"]["frame"] == ["温度", "负荷", "能耗"]
    split = _node_of(outcome, "split_dataset").io
    assert sorted(split["outputs"]) == ["test", "train"]


async def test_a_failing_node_stops_the_run_and_skips_the_rest() -> None:
    """验证节点失败后终止运行并将后续节点标记为跳过且序号连续。"""
    graph = linear_graph()
    graph.nodes[3].config = {"target_column": "没有这一列"}
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(50)})
    outcome = await execute_graph(graph, execution=execution)
    assert outcome.status == "failed"
    assert [item.status for item in outcome.nodes] == ["succeeded"] * 3 + [
        "failed"
    ] + ["skipped"] * 2
    assert [item.ordinal for item in outcome.nodes] == [0, 1, 2, 3, 4, 5]


async def test_skipped_nodes_are_persisted_too() -> None:
    """验证被跳过的节点同样被持久化。"""
    graph = linear_graph()
    graph.nodes[3].config = {"target_column": "没有这一列"}
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(50)})
    await execute_graph(graph, execution=execution)
    statuses = [item.status for item in PERSISTED[id(execution)]]
    assert statuses.count("skipped") == 2


async def test_the_failure_reason_is_human_readable() -> None:
    """验证算子错误原因以可读文本透出。"""
    graph = linear_graph()
    graph.nodes[3].config = {"target_column": "没有这一列"}
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(50)})
    outcome = await execute_graph(graph, execution=execution)
    assert outcome.error_text == "上游数据里没有列「没有这一列」"


async def test_a_timeout_becomes_a_readable_node_failure() -> None:
    """验证节点超时转为可读的失败原因。"""
    execution = execution_of(
        BoomRunner(on="standardize", error=TimeoutError()),
        frames={"s": linear_frame(50)},
    )
    outcome = await execute_graph(linear_graph(), execution=execution)
    assert outcome.status == "failed"
    assert outcome.error_text == TIMEOUT_REASON


async def test_a_source_failure_becomes_that_node_failing() -> None:
    """验证源节点取数失败时该节点状态为失败并上报错误文本。"""
    execution = execution_of(DirectRunner(), failures={"s": "台账不存在"})
    outcome = await execute_graph(linear_graph(), execution=execution)
    assert outcome.status == "failed"
    assert outcome.nodes[0].status == "failed"
    assert outcome.error_text == "台账不存在"


async def test_cancelling_stops_at_the_next_node_boundary() -> None:
    """验证取消操作在下一节点边界生效并跳过其余节点。"""
    execution = execution_of(
        DirectRunner(), frames={"s": linear_frame(50)}, cancel_after=2
    )
    outcome = await execute_graph(linear_graph(), execution=execution)
    assert outcome.status == "cancelled"
    assert [item.status for item in outcome.nodes] == ["succeeded"] * 2 + [
        "skipped"
    ] * 4


async def test_a_cancel_during_the_last_node_still_cancels_the_run() -> None:
    """验证最后一个节点执行期间收到取消仍将运行置为已取消。"""
    graph = linear_graph()
    execution = execution_of(
        DirectRunner(),
        frames={"s": linear_frame(50)},
        cancel_after=len(graph.nodes),
    )
    outcome = await execute_graph(graph, execution=execution)
    assert outcome.status == "cancelled"
    assert [item.status for item in outcome.nodes] == ["succeeded"] * 6


async def test_run_previews_stay_within_the_budget() -> None:
    """验证单次运行所有摘要总字节数不超过预算上限。"""
    total = sum(
        len(json.dumps(item.preview, ensure_ascii=False).encode())
        for item in (await run_linear(500)).nodes
    )
    assert total <= RUN_PREVIEW_MAX_BYTES


async def test_the_run_budget_counts_the_bytes_it_really_wrote() -> None:
    """验证运行级摘要预算按实际写入字节累计。"""
    ids = _source_ids(40)
    frames = {node_id: linear_frame(3) for node_id in ids}
    execution = execution_of(DirectRunner(), frames=frames)
    outcome = await execute_graph(_many_sources(ids), execution=execution)
    thirty_third = outcome.nodes[32].preview["frame"]
    assert thirty_third["kind"] == "frame"
    assert thirty_third["columns"]
    assert outcome.nodes[-1].preview["frame"]["columns"]
    assert all(item.is_preview_truncated is False for item in outcome.nodes)


async def test_a_run_that_fills_the_budget_stubs_the_rest() -> None:
    """验证摘要超出预算时后续端口降级为桩且总量不超限。"""
    ids = _source_ids(62)
    execution = execution_of(
        DirectRunner(), frames=dict.fromkeys(ids, _wide_frame())
    )
    outcome = await execute_graph(_many_sources(ids), execution=execution)
    assert outcome.nodes[0].preview["frame"]["columns"]
    assert set(outcome.nodes[-1].preview["frame"]) == {
        "kind",
        "note",
        "data_period",
    }
    total = sum(
        len(json.dumps(item.preview, ensure_ascii=False).encode())
        for item in outcome.nodes
    )
    assert total <= RUN_PREVIEW_MAX_BYTES


async def test_a_frame_preview_reports_column_statistics() -> None:
    """验证帧摘要包含每列的空值率与最值统计。"""
    frame = Frame(
        columns=(FrameColumn(key="温度", name="温度", dtype="number"),),
        rows=((1.0,), (None,), (3.0,)),
    )
    execution = execution_of(DirectRunner(), frames={"s": frame})
    outcome = await execute_graph(_source_only(), execution=execution)
    stat = outcome.nodes[0].preview["frame"]["columns"][0]
    assert stat["null_ratio"] > 0
    assert stat["min"] == 1.0
    assert stat["max"] == 3.0


def _without_standardize() -> PipelineGraph:
    """构造移除标准化节点的线性流水线。"""
    graph = linear_graph()
    graph.nodes = [item for item in graph.nodes if item.id != "z"]
    graph.edges = [edge for edge in graph.edges if edge.id not in {"e2", "e3"}]
    graph.edges.append(
        GraphEdge(
            id="relink",
            from_node="f",
            from_port="frame",
            to_node="p",
            to_port="frame",
        )
    )
    return graph


def _source_ids(count: int) -> tuple[str, ...]:
    """生成固定宽度的取数节点 ID 元组。Args: count。"""
    return tuple(f"s{index:02d}" for index in range(count))


def _many_sources(ids: tuple[str, ...]) -> PipelineGraph:
    """构造由多个独立取数节点组成的流水线。Args: ids。"""
    return PipelineGraph(
        nodes=[
            node(node_id, "ledger_source", table_code="energy_h")
            for node_id in ids
        ]
    )


def _wide_frame() -> Frame:
    """构造 200 行 60 列的宽数据帧。"""
    return Frame(
        columns=tuple(
            FrameColumn(key=f"c{index}", name=f"列{index}", dtype="number")
            for index in range(60)
        ),
        rows=tuple(
            tuple(float(row * index % 97) + 0.123456 for index in range(60))
            for row in range(200)
        ),
    )


def _source_only() -> PipelineGraph:
    """构造仅含单个取数节点的流水线。"""
    return PipelineGraph(
        nodes=[node("s", "ledger_source", table_code="energy_h")]
    )


def _preview_of(
    outcome: RunOutcome, operator: str, port: str
) -> dict[str, object]:
    """提取指定算子指定端口的摘要字典。Args: outcome, operator, port。"""
    return _node_of(outcome, operator).preview[port]


def _node_of(outcome: RunOutcome, operator: str) -> NodeOutcome:
    """提取指定算子的节点运行记录。Args: outcome, operator。"""
    for item in outcome.nodes:
        if item.operator == operator:
            return item
    raise AssertionError(f"运行里没有 {operator} 这个节点")

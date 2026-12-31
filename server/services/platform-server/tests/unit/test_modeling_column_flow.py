"""验证管线列流静态推导与实际运行输入输出一致性契约。

参见 docs/MODELING_PLATFORM_DESIGN.md D2 / D3。
"""

from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.schemas.graph import GraphNode, PipelineGraph
from platform_server.apps.modeling.services.graph_walk import (
    column_flow,
    known_keys_by_node,
)
from platform_server.apps.modeling.services.run_executor import execute_graph
from unit.modeling_fakes import (
    DirectRunner,
    execution_of,
    linear_frame,
    linear_graph,
    node,
)

TABLE = "energy_h"  # 测试台账表编码
PICKED = ["温度", "负荷", "能耗"]  # 预设选取列名列表


def _nodes(graph: PipelineGraph) -> dict[str, GraphNode]:
    """构建图节点标识到节点对象的映射。Args: graph。"""
    return graph.node_by_id()


def test_the_source_declares_the_columns_it_was_configured_to_take() -> None:
    """验证取数节点输出列与配置选取列及顺序一致。"""
    graph = linear_graph()
    flow = column_flow(graph, _nodes(graph))
    assert flow["s"].outputs["frame"] == tuple(PICKED)


def test_an_open_ended_source_makes_everything_downstream_unknown() -> None:
    """验证未限定列名的取数节点导致下游静态列集均为未知。"""
    graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code=TABLE, columns=[]),
            node("f", "fill_missing"),
        ],
        edges=list(linear_graph().edges[:1]),
    )
    flow = column_flow(graph, _nodes(graph))
    assert flow["s"].outputs["frame"] is None
    assert flow["f"].inputs["frame"] is None
    assert known_keys_by_node(graph, _nodes(graph))["f"] is None


def test_the_scored_frame_is_not_the_training_columns() -> None:
    """验证打分输出端口声明为真实与预测标签两列。"""
    graph = linear_graph()
    flow = column_flow(graph, _nodes(graph))
    assert flow["m"].outputs["scored"] == ("y_true", "y_pred")
    assert flow["e"].inputs["scored"] == ("y_true", "y_pred")


def test_both_split_outputs_carry_the_same_columns() -> None:
    """验证切分节点的训练与测试输出端口列集一致。"""
    graph = linear_graph()
    flow = column_flow(graph, _nodes(graph))
    assert flow["p"].outputs["train"] == flow["p"].outputs["test"]
    assert flow["p"].outputs["train"] == tuple(PICKED)


async def test_the_declaration_matches_what_the_operators_really_did() -> None:
    """验证非取数算子的静态列声明与实际运行结果完全一致。"""
    graph = linear_graph()
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(80)})
    outcome = await execute_graph(graph, execution=execution)
    flow = column_flow(graph, _nodes(graph))
    for item in outcome.nodes:
        if registry.get(item.operator).CATEGORY == "source":
            continue
        actual_in = {
            port: tuple(keys) for port, keys in item.io["inputs"].items()
        }
        declared = registry.get(item.operator).describe_columns(
            registry.get(item.operator).CONFIG_MODEL.model_validate(
                _nodes(graph)[item.node_id].config
            ),
            actual_in,
        )
        for port, keys in item.io["outputs"].items():
            assert declared[port] == tuple(keys), (item.operator, port)
        assert flow[item.node_id].inputs == actual_in, item.operator

"""流水线图校验规则与中文错误提示测试。"""

from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    PipelineGraph,
)
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.pipeline_service import check_result
from unit.modeling_fakes import linear_graph, node


def messages(graph: PipelineGraph) -> list[str]:
    """返回图校验产生的错误文案列表。Args: graph。"""
    return [issue.message for issue in check_graph(graph)]


def test_the_minimal_pipeline_is_valid() -> None:
    """验证最小闭环流水线通过图校验。"""
    assert check_graph(linear_graph()) == []


def test_an_empty_pipeline_says_so() -> None:
    """验证空流水线返回引导性的中文校验提示。"""
    assert messages(PipelineGraph()) == ["流水线是空的，先拖一个取数算子进来"]


def test_an_unknown_operator_is_rejected() -> None:
    """验证未知算子码被拒绝并输出中文提示。"""
    graph = PipelineGraph(nodes=[node("x", "custom_code")])
    assert messages(graph) == ["不认识的算子「custom_code」"]


def test_missing_required_config_is_reported_in_chinese() -> None:
    """验证必填参数缺失时报错使用中文参数标题。"""
    graph = PipelineGraph(nodes=[node("p", "split_dataset")])
    assert "参数「目标列」是必填的" in messages(graph)


def test_a_source_with_no_table_picked_is_caught_at_save_time() -> None:
    """验证源节点未选择数据台账时在图校验阶段报错。"""
    graph = PipelineGraph(nodes=[node("s", "ledger_source", table_code="")])
    assert "参数「数据台账」不能留空" in messages(graph)


def test_an_unknown_config_key_is_rejected() -> None:
    """验证未知配置参数键被拒绝。"""
    graph = PipelineGraph(
        nodes=[node("p", "split_dataset", target_column="能耗", nope=1)]
    )
    assert "参数「nope」这个算子不认识" in messages(graph)


def test_out_of_range_config_is_reported() -> None:
    """验证越界的数值配置参数报错。"""
    graph = PipelineGraph(
        nodes=[node("p", "split_dataset", target_column="能耗", test_ratio=9.0)]
    )
    assert "参数「测试集比例」太大了" in messages(graph)


def test_contract_mismatch_is_rejected() -> None:
    """验证端口契约不匹配的连线被拒绝。"""
    graph = linear_graph()
    graph.edges.append(
        GraphEdge(
            id="bad",
            from_node="m",
            from_port="model",
            to_node="f",
            to_port="frame",
        )
    )
    assert "「线性回归」的输出接不到「缺失值填充」的这个入口上" in messages(
        graph
    )


def test_an_unknown_port_is_rejected() -> None:
    """验证连接到不存在端口的连线被拒绝。"""
    graph = linear_graph()
    graph.edges[0] = GraphEdge(
        id="e1",
        from_node="s",
        from_port="没有这个口",
        to_node="f",
        to_port="frame",
    )
    assert "这条连线接在一个不存在的端口上" in messages(graph)


def test_two_edges_into_one_input_are_rejected() -> None:
    """验证同一输入端口接入多条连线被拒绝。"""
    graph = linear_graph()
    graph.edges.append(
        GraphEdge(
            id="dup",
            from_node="s",
            from_port="frame",
            to_node="f",
            to_port="frame",
        )
    )
    assert "同一个输入口接了两条线" in messages(graph)


def test_a_missing_wire_on_a_required_port_is_reported() -> None:
    """验证必填输入端口未连线时报告缺失入口。"""
    graph = linear_graph()
    graph.edges = [edge for edge in graph.edges if edge.id != "e5"]
    assert "入口「测试集」还没接线" in messages(graph)


def test_a_cycle_is_rejected() -> None:
    """验证流水线存在环路时被拒绝。"""
    graph = PipelineGraph(
        nodes=[node("a", "fill_missing"), node("b", "fill_missing")],
        edges=[
            GraphEdge(
                id="ab",
                from_node="a",
                from_port="frame",
                to_node="b",
                to_port="frame",
            ),
            GraphEdge(
                id="ba",
                from_node="b",
                from_port="frame",
                to_node="a",
                to_port="frame",
            ),
        ],
    )
    assert "流水线里有环，数据会绕回自己" in messages(graph)


def test_an_isolated_node_is_reported() -> None:
    """验证未连线的孤立节点被报告。"""
    graph = linear_graph()
    graph.nodes.append(node("lonely", "fill_missing"))
    assert "这个节点没有连进流水线" in messages(graph)


def test_a_column_typo_is_caught_at_save_time() -> None:
    """验证下游引用不存在的列名时在图校验阶段报错。"""
    graph = linear_graph()
    graph.nodes[1].config = {"columns": ["没有这一列"]}
    assert (
        "参数「处理列」里的列「没有这一列」上游没有，"
        "上游现有：温度、能耗、负荷" in messages(graph)
    )


def test_a_narrowed_source_names_the_downstream_parameter() -> None:
    """验证上游缩减列后报错指出下游参数及上游可用列。"""
    graph = linear_graph()
    graph.nodes[0].config["columns"] = ["负荷", "能耗"]
    graph.nodes[1].config = {"columns": ["温度", "负荷"]}
    assert messages(graph) == [
        "参数「处理列」里的列「温度」上游没有，上游现有：能耗、负荷"
    ]


def test_a_narrowed_source_alone_is_valid() -> None:
    """验证仅缩减源节点输出列而下游未显式指定列时校验通过。"""
    graph = linear_graph()
    graph.nodes[0].config["columns"] = ["负荷", "能耗"]
    graph.nodes[3].config = {"target_column": "能耗"}
    assert check_graph(graph) == []


def test_column_checks_are_skipped_when_the_source_lists_no_columns() -> None:
    """验证源节点未指定列清单时跳过静态列名校验。"""
    graph = linear_graph()
    graph.nodes[0].config = {"table_code": "energy_h"}
    graph.nodes[1].config = {"columns": ["运行期才知道有没有"]}
    assert check_graph(graph) == []


def test_two_splits_downstream_of_a_fitting_operator_are_rejected() -> None:
    """验证拟合算子下游存在多个切分节点时被拒绝。"""
    graph = linear_graph()
    graph.nodes.append(node("p2", "split_dataset", target_column="能耗"))
    graph.edges.append(
        GraphEdge(
            id="e7",
            from_node="z",
            from_port="frame",
            to_node="p2",
            to_port="frame",
        )
    )
    assert "这一步下游有多个切分，说不清按哪一个防泄漏" in messages(graph)


def test_an_empty_identifier_list_is_reported_in_chinese() -> None:
    """验证取数标识列表为空时输出中文错误提示。"""
    graph = PipelineGraph(nodes=[node("b", "bdm_source", identifiers=[])])
    found = [text for text in messages(graph) if "取数标识" in text]
    assert found == ["参数「取数标识」至少要选一项"]


def test_an_unknown_operator_wired_to_a_node_is_reported_not_raised() -> None:
    """验证连线的未知算子以校验问题返回而不抛异常。"""
    graph = PipelineGraph(
        nodes=[node("x", "nope"), node("t", "time_feature")],
        edges=[
            GraphEdge(
                id="xt",
                from_node="x",
                from_port="frame",
                to_node="t",
                to_port="frame",
            )
        ],
    )
    assert messages(graph) == ["不认识的算子「nope」"]


def test_the_check_result_survives_an_unknown_operator() -> None:
    """验证对外校验结果接口面对未知算子仍返回无效结果。"""
    graph = PipelineGraph(
        nodes=[node("x", "nope"), node("t", "time_feature")],
        edges=[
            GraphEdge(
                id="xt",
                from_node="x",
                from_port="frame",
                to_node="t",
                to_port="frame",
            )
        ],
    )
    result = check_result(graph)
    assert not result.is_valid
    assert [item.message for item in result.issues] == ["不认识的算子「nope」"]

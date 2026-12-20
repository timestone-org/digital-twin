"""验证静态图检查仅校验当前生效分支引用的条件列。"""

from platform_server.apps.modeling.schemas.graph import GraphEdge, PipelineGraph
from platform_server.apps.modeling.services.graph_check import check_graph
from unit.modeling_fakes import node


def calculation_graph(*, right_mode: str | None) -> PipelineGraph:
    """构造带列运算节点的流水线图。Args: right_mode。"""
    config: dict[str, object] = {
        "left_column": "energy",
        "right_column": "old_column",
    }
    if right_mode is not None:
        config["right_mode"] = right_mode
    return PipelineGraph(
        nodes=[
            node(
                "source",
                "ledger_source",
                table_code="energy",
                columns=["energy"],
            ),
            node("math", "column_math", **config),
        ],
        edges=[
            GraphEdge(
                id="edge",
                from_node="source",
                from_port="frame",
                to_node="math",
                to_port="frame",
            )
        ],
    )


def test_constant_calculation_ignores_retained_inactive_column() -> None:
    """验证常量计算模式忽略保留但未激活的右侧列引用。"""
    assert check_graph(calculation_graph(right_mode="constant")) == []


def test_default_mode_uses_operator_default_for_column_visibility() -> None:
    """验证未显式指定模式时按算子默认配置判定条件列可见性。"""
    assert check_graph(calculation_graph(right_mode=None)) == []


def test_column_calculation_still_rejects_missing_active_column() -> None:
    """验证列计算模式仍拒绝缺失的生效右侧列引用。"""
    issues = check_graph(calculation_graph(right_mode="column"))
    assert len(issues) == 1
    assert "old_column" in issues[0].message
    assert issues[0].node_id == "math"

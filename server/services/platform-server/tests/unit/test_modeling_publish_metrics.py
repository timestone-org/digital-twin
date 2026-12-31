"""验证发布时从评估算子提取并冻结模型指标的规则。"""

from typing import Any

from platform_server.apps.modeling.schemas.graph import (
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.model_service import (
    published_metrics_of,
)

REGRESSION = {"r2": 0.93, "rmse": 1.2}  # 回归评估示例指标。
# 残差分析示例指标。
RESIDUALS = {"residual_mean": -0.4, "residual_std": 1.1}
FOLDS = {"folds": 3.0, "score_mean": 0.8}  # 交叉验证示例指标。


def graph_of(*nodes: tuple[str, str]) -> PipelineGraph:
    """按节点标识与算子名构造无边流水线图。

    Args: nodes。
    """
    return PipelineGraph(
        nodes=[
            GraphNode(id=node_id, operator=operator)
            for node_id, operator in nodes
        ]
    )


def record_of(metrics: dict[str, Any]) -> NodeRecord:
    """构造包含指定指标摘要的节点运行记录。

    Args: metrics。
    """
    return NodeRecord(
        preview={"metrics": {"kind": "metrics", "metrics": metrics}},
        fitted=None,
        io={},
    )


def test_the_frozen_metrics_come_from_the_evaluation_operator() -> None:
    """验证冻结指标取自评估算子而非其他输出指标的节点。"""
    graph = graph_of(("a", "residual_analysis"), ("b", "regression_metrics"))
    records = {"a": record_of(RESIDUALS), "b": record_of(REGRESSION)}
    assert published_metrics_of(graph, records) == REGRESSION


def test_a_residual_step_in_front_no_longer_wins_the_race() -> None:
    """验证前置的残差分析节点不会覆盖评估算子指标。"""
    graph = graph_of(("a", "residual_analysis"), ("b", "regression_metrics"))
    records = {"a": record_of(RESIDUALS), "b": record_of(REGRESSION)}
    assert "residual_mean" not in published_metrics_of(graph, records)


def test_a_cross_validation_step_is_not_the_model_score_either() -> None:
    """验证仅包含交叉验证节点时冻结指标为空字典。"""
    graph = graph_of(("a", "cross_validate"))
    assert published_metrics_of(graph, {"a": record_of(FOLDS)}) == {}


def test_an_empty_metrics_dictionary_lets_the_next_one_win() -> None:
    """验证空指标字典不会阻断后续有效评估节点的指标提取。"""
    graph = graph_of(
        ("a", "feature_importance"),
        ("b", "classification_metrics"),
    )
    records = {"a": record_of({}), "b": record_of({"accuracy": 0.88})}
    assert published_metrics_of(graph, records) == {"accuracy": 0.88}


def test_an_evaluation_node_without_a_record_is_skipped() -> None:
    """验证缺少运行记录的评估节点会被跳过而不抛异常。"""
    graph = graph_of(("a", "regression_metrics"), ("b", "regression_metrics"))
    assert published_metrics_of(graph, {"b": record_of(REGRESSION)}) == (
        REGRESSION
    )


def test_a_graph_without_any_evaluation_step_freezes_nothing() -> None:
    """验证不含评估算子的图冻结空指标字典。"""
    graph = graph_of(("a", "linear_regression"))
    assert published_metrics_of(graph, {"a": record_of(REGRESSION)}) == {}

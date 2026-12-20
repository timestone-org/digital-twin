"""观察挂载契约、计算图同一性与旧版整图保存。"""

import pytest
from pydantic import ValidationError

from platform_server.apps.modeling.errors import (
    GraphInvalid,
    GraphRevisionConflict,
)
from platform_server.apps.modeling.operators import registry
from platform_server.apps.modeling.protocols import ObservationKind
from platform_server.apps.modeling.schemas.graph import (
    GraphObservation,
    PipelineGraph,
)
from platform_server.apps.modeling.services.graph_revision import (
    computation_key,
    frozen_graph,
    require_current,
    revision_of,
)
from platform_server.apps.modeling.services.graph_walk import (
    prediction_path,
    topological_order,
)
from platform_server.apps.modeling.services.observations import (
    observation_issues,
    require_observations,
)
from platform_server.apps.modeling.services.pipeline_service import check_result
from platform_server.apps.modeling.services.pipeline_transfer import (
    inspect_document,
)
from platform_server.apps.modeling.services.presenters import graph_of
from unit.modeling_fakes import edge, linear_graph, node
from unit.test_modeling_transfer import document


def attached(
    source: str = "e",
    port: str = "metrics",
    kind: ObservationKind = "residual_histogram",
) -> PipelineGraph:
    """构造挂载观察节点的计算图。Args: source, port, kind。"""
    graph = linear_graph()
    graph.format_version = "1.1"
    graph.observations = [
        GraphObservation(
            id="chart", source_node=source, source_port=port, kind=kind
        )
    ]
    return graph


def test_legacy_wire_format_and_complete_frozen_snapshot() -> None:
    """验证旧版序列化格式兼容性与冻结快照完整性。"""
    assert "observations" not in linear_graph().model_dump()
    graph = attached()
    frozen = frozen_graph(graph)
    assert frozen.observations == graph.observations
    assert inspect_document(document(graph)).can_import
    assert PipelineGraph.model_validate_json(graph.model_dump_json()) == graph
    assert topological_order(graph) == topological_order(linear_graph())
    assert prediction_path(graph, "m") == prediction_path(linear_graph(), "m")
    assert check_result(graph).computation_key == computation_key(frozen)


@pytest.mark.parametrize(
    "raw",
    [
        {"format_version": "1.0", "observations": []},
        {"format_version": "1.1"},
        {"format_version": "1.1", "observations": None},
        {"format_version": "2.0"},
    ],
)
def test_incompatible_format_cannot_be_silently_edited(
    raw: dict[str, object],
) -> None:
    """验证不兼容的格式版本被拒绝解析。Args: raw。"""
    with pytest.raises(ValidationError):
        PipelineGraph.model_validate(raw)
    with pytest.raises(GraphInvalid):
        graph_of(raw)


def test_stale_clients_cannot_erase_observers() -> None:
    """验证过期版本校验会阻止误删观察节点。"""
    old = linear_graph()
    chart = attached()
    old_key = revision_of(old.model_dump())
    raw = chart.model_dump()
    require_current(old.model_dump(), old, None)
    require_current(old.model_dump(), chart, old_key)
    empty = chart.model_copy(update={"observations": []})
    require_current(raw, empty, revision_of(raw))
    for graph, key in (
        (old, None),
        (old, revision_of(raw)),
        (chart, None),
        (empty, old_key),
    ):
        with pytest.raises(GraphRevisionConflict):
            require_current(raw, graph, key)
    with pytest.raises(GraphRevisionConflict):
        require_current({"format_version": "future"}, chart, old_key)


def test_calculation_key_ignores_layout_but_freezes_split_and_defaults() -> (
    None
):
    """验证计算键忽略布局字段但随计算配置变化。"""
    graph = attached()
    before = check_result(graph).computation_key
    graph.nodes.reverse()
    graph.edges.reverse()
    graph.edges[0].id = "renamed"
    graph.nodes[0].alias = "改名"
    graph.nodes[0].position.left = 100
    assert before
    assert check_result(graph).computation_key == before
    graph.node_by_id()["p"].config["test_ratio"] = 0.4
    assert before != check_result(graph).computation_key


@pytest.mark.parametrize(
    ("source", "port", "kind"),
    [
        ("s", "frame", "missing_rate"),
        ("p", "train", "missing_rate"),
        ("p", "test", "missing_rate"),
        ("m", "scored", "prediction_scatter"),
        ("e", "metrics", "residual_histogram"),
        ("e", "metrics", "prediction_scatter"),
    ],
)
def test_valid_source_ports(
    source: str, port: str, kind: ObservationKind
) -> None:
    """验证合法源端口支持挂载对应观察类型。Args: source, port, kind。"""
    assert not observation_issues(attached(source, port, kind))


@pytest.mark.parametrize(
    ("source", "port", "kind"),
    [
        ("d", "frame", "missing_rate"),
        ("m", "model", "prediction_scatter"),
        ("chart", "scored", "prediction_scatter"),
        ("e", "metrics", "confusion_matrix"),
        ("p", "train", "residual_histogram"),
    ],
)
def test_invalid_attachment_identifies_the_observation(
    source: str, port: str, kind: ObservationKind
) -> None:
    """验证非法挂载报错并定位观察节点标识。Args: source, port, kind。"""
    graph = attached(source, port, kind)
    result = check_result(graph)
    assert not result.is_valid
    assert result.observation_issues[0].observation_id == "chart"
    assert not inspect_document(document(graph)).can_import
    with pytest.raises(GraphInvalid):
        require_observations(graph)


def test_evaluation_checks_original_scoring_task() -> None:
    """验证评估观察节点按上游打分任务校验兼容性。"""
    graph = attached()
    graph.node_by_id()["m"].operator = "classification_model"
    assert observation_issues(graph)
    graph.node_by_id()["e"].operator = "classification_metrics"
    assert graph.observations
    graph.observations[0].kind = "confusion_matrix"
    assert not observation_issues(graph)
    graph.node_by_id()["m"].operator = "tree_regressor"
    assert observation_issues(graph)
    graph.node_by_id()["e"].operator = "residual_analysis"
    graph.observations[0].kind = "prediction_scatter"
    graph.nodes.append(node("clamp", "round_prediction"))
    graph.edges[-1] = edge("replacement", "clamp", "scored", "e", "scored")
    graph.edges.append(edge("post", "m", "scored", "clamp", "scored"))
    assert not observation_issues(graph)
    graph.node_by_id()["m"].operator = "anomaly_model"
    assert observation_issues(graph)


def test_time_columns_require_known_numeric_types_and_available_index() -> None:
    """验证时序观察要求时间索引可用且选中列为已知数值列。"""
    graph = attached("p", "train", "time_series")
    assert graph.observations
    item = graph.observations[0]
    item.columns = ["温度"]
    assert not observation_issues(graph)
    item.columns = ["bad"]
    assert observation_issues(graph)
    item.columns = ["温度", "温度"]
    assert observation_issues(graph)
    item.columns = ["温度"]
    graph.node_by_id()["z"].operator = "correlation"
    assert (
        "time_series" not in check_result(graph).observation_kinds["p"]["train"]
    )
    graph = attached("s", "frame", "time_series")
    assert graph.observations
    graph.observations[0].columns = ["point"]
    source = graph.node_by_id()["s"]
    source.operator = "bdm_source"
    source.config = {"identifiers": ["point"], "value_type": "string"}
    result = check_result(graph)
    shape = result.observation_outputs["s"]["frame"]
    assert shape.has_time_index
    assert shape.columns
    assert shape.columns[0].dtype == "string"
    assert result.observation_issues
    source.config["value_type"] = "number"
    assert not observation_issues(graph)


def test_chart_catalog_handles_different_metrics_and_aggregated_frames() -> (
    None
):
    """验证观察目录覆盖不同指标与聚合帧并校验标识唯一性。"""
    for code, kind in (
        ("anomaly_distance", "anomaly_rate"),
        ("anomaly_model", "anomaly_rate"),
        ("correlation", "correlation_heatmap"),
        ("describe_stats", "quantile_box"),
    ):
        assert any(
            kind in kinds
            for kinds in registry.get(code).spec().observation_kinds.values()
        )
    assert not registry.get("cross_validate").spec().observation_kinds
    graph = attached()
    assert graph.observations
    graph.observations[0].id = "m"
    assert observation_issues(graph)
    graph.observations[0].id = "chart"
    graph.observations.append(graph.observations[0])
    assert len(observation_issues(graph)) == 2

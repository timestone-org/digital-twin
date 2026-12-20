"""预测后处理：算子口径、图校验，以及发布件在线上真的走了这一步。"""

import math

import pytest
from pydantic import ValidationError

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    PredictionPostprocess,
    registry,
)
from platform_server.apps.modeling.operators.postprocess import UNTOUCHED_NOTE
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.publish_service import (
    Publishable,
    inspect_run,
)
from platform_server.apps.modeling.services.run_executor import execute_graph
from platform_server.apps.modeling.services.serving import compile_model
from unit.modeling_fakes import (
    DirectRunner,
    edge,
    execution_of,
    linear_frame,
    linear_graph,
    node,
)

NEGATIVE_ROW = [-1000.0, -1000.0]  # 原始预测为负值的测试输入行
WRONG_SOURCE = "后处理只能接在回归模型"  # 后处理接线错误提示片段


def adjusted(
    code: str, config: dict[str, object], value: float
) -> float | None:
    """让一个算子改写一个数。

    Args: code, config, value。
    """
    operator, _ = registry.build(code, config)
    assert isinstance(operator, PredictionPostprocess)
    return operator.adjust_rows([value])[0]


def scored_frame() -> Frame:
    """构造测试用打分帧。"""
    return Frame(
        columns=(
            FrameColumn(key="y_true", name="真实值", dtype="number"),
            FrameColumn(key="y_pred", name="预测值", dtype="number"),
        ),
        rows=((1.0, -2.0), (2.0, 3.0), (3.0, None)),
        index=(10, 20, 30),
    )


@pytest.mark.parametrize(
    ("config", "value", "expected"),
    [
        ({}, -0.5, 0.0),
        ({}, 7.0, 7.0),
        ({"lower": None, "upper": 5.0}, 7.0, 5.0),
        ({"lower": 1.0, "upper": 5.0}, 0.0, 1.0),
    ],
)
def test_clamp_keeps_a_prediction_inside_its_bounds(
    config: dict[str, object], value: float, expected: float
) -> None:
    """验证限幅后处理将预测值裁剪到设定区间。Args: config, value, expected。"""
    assert adjusted("clamp_prediction", config, value) == expected


@pytest.mark.parametrize(
    "config",
    [{"lower": None, "upper": None}, {"lower": 5.0, "upper": 1.0}],
)
def test_clamp_refuses_bounds_that_mean_nothing(
    config: dict[str, object],
) -> None:
    """验证限幅后处理拒绝无意义上下界配置。Args: config。"""
    with pytest.raises(ValidationError):
        registry.build("clamp_prediction", config)


@pytest.mark.parametrize(
    ("op", "value", "expected"),
    [
        ("lt", 4.0, -1.0),
        ("lt", 5.0, 5.0),
        ("lte", 5.0, -1.0),
        ("gt", 6.0, -1.0),
        ("gte", 5.0, -1.0),
        ("eq", 5.0, -1.0),
        ("ne", 5.0, 5.0),
    ],
)
def test_replace_only_fires_when_the_condition_holds(
    op: str, value: float, expected: float
) -> None:
    """验证替换后处理仅在条件成立时生效。Args: op, value, expected。"""
    config = {"op": op, "threshold": 5.0, "value": -1.0}
    assert adjusted("replace_prediction", config, value) == expected


@pytest.mark.parametrize(
    ("config", "value", "expected"),
    [
        ({}, 2.5, 3.0),
        ({"decimals": 2}, 1.005, 1.01),
        ({"mode": "floor"}, -0.5, -1.0),
        ({"mode": "ceil"}, 0.1, 1.0),
        ({}, 1e300, 1e300),
    ],
)
def test_round_uses_decimal_rounding(
    config: dict[str, object], value: float, expected: float
) -> None:
    """验证取整后处理按十进制舍入规则执行。Args: config, value, expected。"""
    assert adjusted("round_prediction", config, value) == expected


@pytest.mark.parametrize(
    "code", ["clamp_prediction", "replace_prediction", "round_prediction"]
)
def test_an_uncomputable_prediction_is_not_dressed_up(code: str) -> None:
    """验证后处理保留 NaN 预测值不作改写。Args: code。"""
    got = adjusted(code, {}, math.nan)
    assert got is not None
    assert math.isnan(got)


def test_only_the_prediction_column_changes() -> None:
    """验证后处理仅修改预测列并保留其他列与索引。"""
    operator, _ = registry.build("clamp_prediction", {})
    made = operator.run({"scored": scored_frame()})["scored"]
    assert made.rows == ((1.0, 0.0), (2.0, 3.0), (3.0, None))
    assert made.index == (10, 20, 30)


def test_the_report_counts_the_values_it_changed() -> None:
    """验证后处理报告统计被修改的预测值与示例。"""
    operator, _ = registry.build("clamp_prediction", {})
    operator.run({"scored": scored_frame()})
    block = operator.report()[0]
    assert block.payload["by_column"][0]["changed"] == 1
    assert block.payload["by_column"][0]["samples"] == [-2.0]


def test_nothing_changed_is_said_out_loud() -> None:
    """验证无数值被改写时报告给出明确提示。"""
    operator, _ = registry.build("clamp_prediction", {"lower": -5.0})
    operator.run({"scored": scored_frame()})
    assert operator.report()[0].payload["notes"][0]["text"] == UNTOUCHED_NOTE


def test_a_report_before_running_or_without_numbers_stays_quiet() -> None:
    """验证运行前为空报告且无数值时仅输出步骤区。"""
    operator, _ = registry.build("clamp_prediction", {})
    assert operator.report() == ()
    empty = Frame(columns=scored_frame().columns, rows=((1.0, None),))
    operator.run({"scored": empty})
    assert [block.zone for block in operator.report()] == ["step"]


def graph_after(
    model: str, *extra: tuple[str, str], port: str = "scored"
) -> PipelineGraph:
    """模型下游挂若干后处理，全部接在同一个口上。

    Args: model, extra（节点 id 与算子码）, port。
    """
    base = linear_graph()
    nodes = [
        node(item.id, model) if item.id == "m" else item for item in base.nodes
    ]
    edges = list(base.edges)
    for seat, (node_id, code) in enumerate(extra):
        nodes.append(node(node_id, code))
        edges.append(edge(f"post{seat}", "m", port, node_id, "scored"))
    return PipelineGraph(nodes=nodes, edges=edges)


def test_a_linear_model_accepts_a_postprocess_chain() -> None:
    """验证回归模型允许串联后处理链。"""
    graph = chained_graph()
    assert check_graph(graph) == []


def test_a_classifier_cannot_take_a_postprocess() -> None:
    """验证分类模型不允许挂载预测后处理。"""
    graph = graph_after("logistic_regression", ("c", "clamp_prediction"))
    messages = [issue.message for issue in check_graph(graph)]
    assert any(WRONG_SOURCE in message for message in messages)


def test_a_postprocess_cannot_sit_on_a_plain_frame() -> None:
    """验证普通数据帧端口不能直接挂载后处理。"""
    base = linear_graph()
    graph = PipelineGraph(
        nodes=[*base.nodes, node("c", "clamp_prediction")],
        edges=[*base.edges, edge("x", "p", "test", "c", "scored")],
    )
    assert [issue.node_id for issue in check_graph(graph)] == ["c"]


def test_one_scored_port_cannot_fork_into_two_chains() -> None:
    """并排两路在线上会先后都过一遍，算出的数与哪一路的评估都对不上。"""
    graph = graph_after(
        "linear_regression",
        ("c", "clamp_prediction"),
        ("r", "round_prediction"),
    )
    messages = [issue.message for issue in check_graph(graph)]
    assert any("只能接一条后处理链" in message for message in messages)


def test_a_cycle_of_postprocess_nodes_does_not_hang_the_check() -> None:
    """验证后处理节点成环时图校验可正常报错退出。"""
    base = linear_graph()
    graph = PipelineGraph(
        nodes=[
            *base.nodes,
            node("c", "clamp_prediction"),
            node("r", "round_prediction"),
        ],
        edges=[
            *base.edges,
            edge("x", "c", "scored", "r", "scored"),
            edge("y", "r", "scored", "c", "scored"),
        ],
    )
    assert check_graph(graph) != []


def chained_graph() -> PipelineGraph:
    """模型 → 限幅 → 取整 → 回归评估，带标准化，不摘风险点。"""
    base = linear_graph()
    return PipelineGraph(
        nodes=[
            *base.nodes,
            node("c", "clamp_prediction", upper=500.0),
            node("r", "round_prediction", decimals=1),
        ],
        edges=[
            *[item for item in base.edges if item.id != "e6"],
            edge("x1", "m", "scored", "c", "scored"),
            edge("x2", "c", "scored", "r", "scored"),
            edge("x3", "r", "scored", "e", "scored"),
        ],
    )


async def published(
    graph: PipelineGraph,
) -> tuple[Publishable, dict[str, NodeRecord]]:
    """真跑一遍图再判发布。

    Args: graph。
    """
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(120)})
    outcome = await execute_graph(graph, execution=execution)
    records = {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }
    return inspect_run(graph, records), records


async def test_a_published_model_postprocesses_its_prediction_online() -> None:
    """验证发布模型的单行与批量推理均执行后处理且结果一致。"""
    raw, _ = await published(linear_graph())
    assert raw.is_servable is True, raw.reason
    raw_value = compile_model(raw.serving).predict(NEGATIVE_ROW)
    assert raw_value is not None
    assert raw_value < 0

    verdict, _ = await published(chained_graph())
    assert verdict.is_servable is True, verdict.reason
    compiled = compile_model(verdict.serving)
    assert compiled.predict(NEGATIVE_ROW) == 0.0
    assert compiled.predict_many([(NEGATIVE_ROW, None)]) == [0.0]


async def test_the_upper_bound_and_rounding_both_run_in_order() -> None:
    """验证多个后处理步骤按串联顺序依次生效。"""
    verdict, _ = await published(chained_graph())
    assert compile_model(verdict.serving).predict([1000.0, 1000.0]) == 500.0
    operators = [step["operator"] for step in verdict.serving["steps"]]
    assert operators[-3:] == [
        "linear_regression",
        "clamp_prediction",
        "round_prediction",
    ]


async def test_the_signature_tells_people_about_the_postprocess() -> None:
    """验证发布签名记录后处理算子清单。"""
    verdict, _ = await published(chained_graph())
    assert [item["operator"] for item in verdict.signature["postprocess"]] == [
        "clamp_prediction",
        "round_prediction",
    ]


async def test_evaluation_downstream_scores_the_processed_prediction() -> None:
    """评估接在后处理之后，指标算的是处理后的数。"""
    _, plain = await published(linear_graph())
    _, processed = await published(chained_graph())
    assert (
        plain["e"].preview["metrics"]["metrics"]["rmse"]
        != processed["e"].preview["metrics"]["metrics"]["rmse"]
    )


def test_startup_zero_uses_unfilled_observation_at_matching_event() -> None:
    """验证达标归零后处理按事件索引匹配未填充观测值。"""
    operator, _ = registry.build("hvac_compliance_zero", {})
    facts = Frame(
        (FrameColumn("instant_compliance", "达标", "number"),),
        ((None,), (1.0,), (0.0,)),
        index=(20, 10, 30),
    )
    made = operator.run({"scored": scored_frame(), "facts": facts})["scored"]
    assert made.rows == ((1.0, 0.0), (2.0, 3.0), (3.0, None))


def test_frozen_zero_uses_actual_input_before_median_fill() -> None:
    """验证推理期达标归零基于填充前原始输入判断。"""
    key = "instant_compliance"
    model = compile_model(
        {
            "format_version": "2.1",
            "entry_columns": [{"key": key}],
            "steps": [
                {
                    "operator": "fill_missing",
                    "config": {"strategy": "median"},
                    "fitted": {key: 1.0},
                },
                {
                    "operator": "linear_regression",
                    "fitted": {"coef": {key: 0.0}, "intercept": 0.25},
                },
                {"operator": "hvac_compliance_zero"},
            ],
        }
    )
    rows = [[None], [0.0], [1.0]]
    assert [model.predict(row) for row in rows] == [0.25, 0.25, 0.0]
    assert model.predict_many([(row, None) for row in rows]) == [
        0.25,
        0.25,
        0.0,
    ]

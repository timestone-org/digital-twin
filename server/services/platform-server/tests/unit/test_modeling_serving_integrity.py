"""建模目标列隔离与异常检测推理路径一致性测试。"""

from dataclasses import replace

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.fitting import (
    PLAN_METHOD,
    PLAN_RANDOM_STATE,
    PLAN_TARGET,
    PLAN_TEST_RATIO,
    fit_columns,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    DTYPE_STRING,
    ROLE_TARGET,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.graph_walk import prediction_path
from platform_server.apps.modeling.services.publish_service import inspect_run
from platform_server.apps.modeling.services.run_executor import (
    RunOutcome,
    execute_graph,
)
from platform_server.apps.modeling.services.serving import compile_model
from unit.anomaly_fakes import normal_frame
from unit.modeling_fakes import DirectRunner, edge, execution_of, node

_SPLIT_PLAN = {  # 默认切分计划样例
    PLAN_TARGET: "y",
    PLAN_METHOD: "sequential",
    PLAN_TEST_RATIO: 0.2,
    PLAN_RANDOM_STATE: 42,
}


def _records_of(outcome: RunOutcome) -> dict[str, NodeRecord]:
    """将运行结果转换为节点记录映射。Args: outcome。"""
    return {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }


def _numeric_frame(*, is_target_role: bool) -> Frame:
    """构造数值测试数据帧。Args: is_target_role。"""
    return Frame(
        columns=(
            FrameColumn(key="x", name="x", dtype=DTYPE_NUMBER),
            FrameColumn(
                key="y",
                name="y",
                dtype=DTYPE_NUMBER,
                role=ROLE_TARGET if is_target_role else "feature",
            ),
        ),
        rows=((1.0, 10.0), (2.0, 20.0), (3.0, 30.0), (4.0, 40.0)),
        index=(1000, 2000, 3000, 4000),
    )


def _string_frame(*, is_target_role: bool) -> Frame:
    """构造字符串测试数据帧。Args: is_target_role。"""
    return Frame(
        columns=(
            FrameColumn(key="tag", name="tag", dtype=DTYPE_STRING),
            FrameColumn(
                key="y",
                name="y",
                dtype=DTYPE_STRING,
                role=ROLE_TARGET if is_target_role else "feature",
            ),
        ),
        rows=((" a ", "lbl_1"), (" b ", "lbl_2")),
    )


@pytest.mark.parametrize(
    ("code", "config"),
    [
        ("numeric_transform", {"columns": ["y"], "method": "abs"}),
        (
            "replace_values",
            {"columns": ["x", "y"], "match": 10.0, "replacement": 0.0},
        ),
        ("binning", {"columns": ["y"], "boundaries": [15.0, 25.0]}),
        ("difference", {"columns": ["y"], "method": "difference"}),
        ("cumulative_stats", {"columns": ["y"], "method": "sum"}),
    ],
)
@pytest.mark.parametrize("is_target_role", [True, False])
def test_feature_numeric_operators_reject_explicit_target_column(
    code: str, config: dict[str, object], is_target_role: bool
) -> None:
    """验证特征数值算子无论切分前后均拒绝显式选择目标列。

    Args: code, config, is_target_role。
    """
    operator, _ = registry.build(code, config)
    operator.bind_runtime(
        tz_offset_minutes=0,
        split_plan=None if is_target_role else dict(_SPLIT_PLAN),
    )
    frame = _numeric_frame(is_target_role=is_target_role)
    with pytest.raises(OperatorError, match="目标列"):
        operator.run({"frame": frame})


def test_evaluate_operators_still_allow_explicit_target_column() -> None:
    """只读评估类算子（描述统计/相关分析）显式选目标列仍放行。"""
    frame = _numeric_frame(is_target_role=True)
    for code in ("describe_stats", "correlation"):
        operator, _ = registry.build(code, {"columns": ["x", "y"]})
        operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
        result = operator.run({"frame": frame})["frame"]
        assert result.row_count > 0


@pytest.mark.parametrize("is_target_role", [True, False])
def test_text_transform_excludes_auto_target_and_rejects_explicit_target(
    is_target_role: bool,
) -> None:
    """验证文本处理自动选列排除目标列且显式选目标列被拒绝。

    Args: is_target_role。
    """
    frame = _string_frame(is_target_role=is_target_role)
    plan = None if is_target_role else dict(_SPLIT_PLAN)

    auto_op, _ = registry.build("text_transform", {"method": "length"})
    auto_op.bind_runtime(tz_offset_minutes=0, split_plan=plan)
    auto_out = auto_op.run({"frame": frame})["frame"]
    assert auto_out.column_of("tag").dtype == DTYPE_NUMBER
    assert auto_out.column_of("y").dtype == DTYPE_STRING
    assert auto_out.values_of("y") == ["lbl_1", "lbl_2"]

    explicit_op, _ = registry.build(
        "text_transform", {"columns": ["y"], "method": "strip"}
    )
    explicit_op.bind_runtime(tz_offset_minutes=0, split_plan=plan)
    with pytest.raises(OperatorError, match="目标列"):
        explicit_op.run({"frame": frame})


@pytest.mark.parametrize("is_target_role", [True, False])
@pytest.mark.parametrize(
    "config",
    [
        {"left_column": "y", "right_mode": "constant", "constant": 2.0},
        {"left_column": "x", "right_mode": "column", "right_column": "y"},
    ],
)
def test_column_math_rejects_target_as_left_or_right_operand(
    is_target_role: bool, config: dict[str, object]
) -> None:
    """验证列间计算在左右操作数任一侧引用目标列时均被拒绝。

    Args: is_target_role, config。
    """
    frame = _numeric_frame(is_target_role=is_target_role)
    operator, _ = registry.build("column_math", config)
    operator.bind_runtime(
        tz_offset_minutes=0,
        split_plan=None if is_target_role else dict(_SPLIT_PLAN),
    )
    with pytest.raises(OperatorError, match="目标列"):
        operator.run({"frame": frame})


def test_fit_columns_excludes_planned_target_when_explicit() -> None:
    """切分前的 fit_columns 显式配置含计划目标列时也应排除该目标列。"""
    frame = _numeric_frame(is_target_role=False)
    assert fit_columns(frame, ["x", "y"], dict(_SPLIT_PLAN)) == ("x",)


def _anomaly_split_transform_graph(
    transform_code: str, transform_config: dict[str, object]
) -> PipelineGraph:
    """构造含切分后变换的异常检测流水线图。

    Args: transform_code, transform_config。
    """
    return PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="motor",
                columns=["电流", "频率", "温度"],
            ),
            node("sp", "split_samples", test_ratio=0.2),
            node("t_train", transform_code, **transform_config),
            node("t_test", transform_code, **transform_config),
            node("m", "anomaly_distance"),
        ],
        edges=[
            edge("e1", "s", "frame", "sp", "frame"),
            edge("e2", "sp", "train", "t_train", "frame"),
            edge("e3", "sp", "test", "t_test", "frame"),
            edge("e4", "t_train", "frame", "m", "train"),
            edge("e5", "t_test", "frame", "m", "test"),
        ],
    )


async def test_anomaly_serving_excludes_test_branch_single_transform() -> None:
    """异常检测推理路径仅沿 train 分支收集，不重复序列化 test 分支变换。"""
    graph = _anomaly_split_transform_graph("standardize", {})
    assert prediction_path(graph, "m") == {"s", "sp", "t_train", "m"}

    source = normal_frame(120)
    outcome = await execute_graph(
        graph, execution=execution_of(DirectRunner(), frames={"s": source})
    )
    assert outcome.status == "succeeded"
    verdict = inspect_run(graph, _records_of(outcome))
    assert verdict.is_servable is True
    assert verdict.serving is not None
    step_ops = [step["operator"] for step in verdict.serving["steps"]]
    assert step_ops == ["standardize", "anomaly_distance"]

    compiled = compile_model(verdict.serving)
    served_score = compiled.predict([33.65, 40.0, 71.0])
    assert served_score is not None
    std_step = verdict.serving["steps"][0]
    model_step = verdict.serving["steps"][1]
    std_op, _ = registry.build("standardize", std_step["config"])
    std_op.load_fitted(std_step["fitted"])
    model_op, _ = registry.build("anomaly_distance", model_step["config"])
    model_op.load_fitted(model_step["fitted"])
    one_row = replace(source, rows=((33.65, 40.0, 71.0),), index=None)
    transformed = std_op.run({"frame": one_row})["frame"]
    expected_score = model_op.predict_rows(transformed)[0]
    assert served_score == pytest.approx(expected_score)


async def test_anomaly_column_changing_post_split_transform_servable() -> None:
    """异常检测在 split_samples 后接改列变换（binning）应可正常发布并推理。"""
    graph = _anomaly_split_transform_graph(
        "binning", {"columns": ["电流"], "boundaries": [30.0, 40.0]}
    )
    assert prediction_path(graph, "m") == {"s", "sp", "t_train", "m"}

    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": normal_frame(120)}),
    )
    assert outcome.status == "succeeded"
    verdict = inspect_run(graph, _records_of(outcome))
    assert verdict.is_servable is True
    assert verdict.serving is not None
    step_ops = [step["operator"] for step in verdict.serving["steps"]]
    assert step_ops == ["binning", "anomaly_distance"]
    score = compile_model(verdict.serving).predict([33.65, 40.0, 71.0])
    assert score is not None
    assert score >= 0.0

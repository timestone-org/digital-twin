"""验证建模流水线发布判定、入口契约、模型签名及预测可用性。"""

from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

import pytest

from platform_server.apps.modeling.operators import OperatorError
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.entry_contract import (
    NodeRecord,
    entry_data_period,
)
from platform_server.apps.modeling.services.model_schema import build_schema
from platform_server.apps.modeling.services.publish_service import inspect_run
from platform_server.apps.modeling.services.run_executor import (
    RunOutcome,
    execute_graph,
)
from platform_server.apps.modeling.services.serving import (
    SERVING_FORMAT_V1,
    compile_model,
)
from unit.modeling_fakes import (
    INTERCEPT,
    SLOPE_LOAD,
    SLOPE_TEMP,
    DirectRunner,
    edge,
    execution_of,
    linear_frame,
    linear_graph,
    node,
)

# 预测验证样本输入与手算预期输出。
SAMPLE_TEMPERATURE = 25.0  # 预测样本温度输入值。
SAMPLE_LOAD = 430.0  # 预测样本负荷输入值。
# 预测样本按线性参数计算的预期输出。
EXPECTED = (
    SLOPE_TEMP * SAMPLE_TEMPERATURE + SLOPE_LOAD * SAMPLE_LOAD + INTERCEPT
)


async def _run() -> tuple[PipelineGraph, dict[str, NodeRecord]]:
    """执行带标准化的最小线性流水线并返回图结构与节点记录。"""
    graph = linear_graph()
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(120)})
    return graph, _records_of(await execute_graph(graph, execution=execution))


def _records_of(outcome: RunOutcome) -> dict[str, NodeRecord]:
    """将运行结果中的逐节点产出转换为发布校验记录映射。

    Args: outcome。
    """
    return {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }


async def test_a_standardized_pipeline_publishes_and_really_predicts() -> None:
    """验证带标准化的流水线发布后能按预期值完成预测。"""
    graph, records = await _run()
    verdict = inspect_run(graph, records)
    assert verdict.is_servable is True, verdict.reason
    got = compile_model(verdict.serving).predict(
        [SAMPLE_TEMPERATURE, SAMPLE_LOAD]
    )
    assert got == pytest.approx(EXPECTED, rel=1e-6)


async def test_the_scales_learned_in_training_are_the_ones_shipped() -> None:
    """验证发布产物中标准化步骤携带训练阶段学到的参数。"""
    graph, records = await _run()
    shipped = _step_of(inspect_run(graph, records).serving, "standardize")
    assert shipped["fitted"] == records["z"].fitted


async def test_a_step_without_its_parameters_is_refused() -> None:
    """验证缺少拟合参数的步骤会被拒绝发布并指明步骤名。"""
    graph, records = await _run()
    records["z"] = replace(records["z"], fitted={})
    verdict = inspect_run(graph, records)
    assert verdict.is_servable is False
    assert "标准化" in verdict.reason


async def test_a_run_from_before_the_columns_existed_is_refused() -> None:
    """验证缺少拟合参数记录的历史运行会被拒绝发布。"""
    graph, records = await _run()
    records = {
        node_id: replace(record, fitted=None)
        for node_id, record in records.items()
    }
    verdict = inspect_run(graph, records)
    assert verdict.is_servable is False
    assert "重跑" in verdict.reason


async def test_the_entry_contract_is_what_the_caller_must_supply() -> None:
    """验证入口契约仅包含特征列且保持选择顺序。"""
    graph, records = await _run()
    entry = inspect_run(graph, records).serving["entry_columns"]
    assert [item["key"] for item in entry] == ["温度", "负荷"]
    assert all(item["dtype"] == "number" for item in entry)


async def test_each_step_declares_the_columns_it_will_really_see() -> None:
    """验证各步骤声明的期望输入列与链路实际输入一致。"""
    graph, records = await _run()
    steps = inspect_run(graph, records).serving["steps"]
    for step in steps:
        assert step["expected_input_columns"] == ["温度", "负荷"]
    assert steps[-1]["operator"] == "linear_regression"


async def test_a_version_published_before_the_upgrade_still_predicts() -> None:
    """验证旧版可服务格式发布件仍能正常加载并输出一致预测值。"""
    graph, records = await _run()
    serving = inspect_run(graph, records).serving
    legacy = {
        "format_version": SERVING_FORMAT_V1,
        "task": serving["task"],
        "input_columns": [item["key"] for item in serving["entry_columns"]],
        "steps": serving["steps"],
    }
    got = compile_model(legacy).predict([SAMPLE_TEMPERATURE, SAMPLE_LOAD])
    assert got == pytest.approx(EXPECTED, rel=1e-6)


async def test_the_signature_says_what_to_feed_the_model() -> None:
    """验证模型签名准确描述输入列元数据、训练统计及输出信息。"""
    graph, records = await _run()
    signature = inspect_run(graph, records).signature
    assert [item["key"] for item in signature["inputs"]] == ["温度", "负荷"]
    temperature = signature["inputs"][0]
    assert temperature["label"] == "环境温度"
    assert temperature["unit"] == "℃"
    assert (
        temperature["training_stats"]["max"]
        > temperature["training_stats"]["min"]
    )
    assert signature["output"]["key"] == "能耗"
    assert signature["output"]["task"] == "regression"
    assert signature["derived"] == []


async def test_the_signature_freezes_the_actual_entry_data_period() -> None:
    """验证模型签名冻结入口节点实际提供的数据周期。"""
    graph, records = await _run()
    period = {
        "kind": "fixed",
        "interval_ms": 1800000,
        "calendar_unit": None,
        "timezone": None,
    }
    source = records["s"]
    records["s"] = replace(
        source,
        preview={
            **source.preview,
            "frame": {**source.preview["frame"], "data_period": period},
        },
    )
    signature = inspect_run(graph, records).signature
    assert signature["data_period"] == period


async def test_a_run_without_period_metadata_has_unknown_data_period() -> None:
    """验证缺少周期元数据的运行在签名中记录未知数据周期。"""
    graph, records = await _run()
    assert inspect_run(graph, records).signature["data_period"] is None


@pytest.mark.parametrize("served", [[], ["missing"]])
def test_an_entry_without_an_upstream_has_unknown_data_period(
    served: list[str],
) -> None:
    """验证无上游节点的入口契约返回未知数据周期。

    Args: served。
    """
    graph = PipelineGraph(nodes=[], edges=[])
    assert entry_data_period(graph, {}, served) is None


async def test_a_filled_column_is_optional_and_says_what_it_falls_back_to() -> (
    None
):
    """验证首步即填充空值的列在签名中标记为可选并给出回填值。"""
    graph, records = await _run()
    inputs = inspect_run(graph, records).signature["inputs"]
    fills = records["f"].fitted or {}
    for item in inputs:
        assert item["is_required"] is False
        assert item["default_on_missing"] == pytest.approx(fills[item["key"]])


async def test_a_fill_behind_a_scaler_does_not_make_a_column_optional() -> None:
    """验证填充位于标准化之后的列在签名中仍保持必填。"""
    graph, records = await _run()
    verdict = inspect_run(graph, records)
    swapped = list(reversed(verdict.serving["steps"][:2]))
    signature = build_schema(
        entry=[
            {
                "key": item.key,
                "label": item.label,
                "unit": item.unit,
                "dtype": item.dtype,
                "stats": item.stats,
            }
            for item in verdict.entry_columns
        ],
        steps=[*swapped, *verdict.serving["steps"][2:]],
        target={"key": "能耗"},
        task="regression",
    )
    assert all(item["is_required"] for item in signature["inputs"])


def test_an_unreadable_serving_format_is_refused() -> None:
    """验证无法识别的可服务格式版本会抛出算子异常。"""
    with pytest.raises(OperatorError):
        compile_model(
            {"format_version": "9.9", "entry_columns": [], "steps": []}
        )


async def _with_time_feature() -> tuple[PipelineGraph, dict[str, NodeRecord]]:
    """执行包含时间特征派生步骤的流水线并返回图结构与节点记录。"""
    graph = linear_graph()
    graph.nodes.insert(1, node("t", "time_feature", parts=["hour"]))
    graph.edges = [item for item in graph.edges if item.id != "e1"]
    graph.edges.insert(0, edge("e1a", "s", "frame", "t", "frame"))
    graph.edges.insert(1, edge("e1b", "t", "frame", "f", "frame"))
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(120)})
    return graph, _records_of(await execute_graph(graph, execution=execution))


async def test_derived_columns_stay_out_of_the_entry_contract() -> None:
    """验证流水线派生的特征列不会出现在入口契约中。"""
    graph, records = await _with_time_feature()
    verdict = inspect_run(graph, records)
    assert verdict.is_servable is True, verdict.reason
    entry = [item["key"] for item in verdict.serving["entry_columns"]]
    assert entry == ["温度", "负荷"]
    assert "ts_hour" in verdict.feature_keys


async def test_each_step_sees_the_columns_that_exist_by_then() -> None:
    """验证派生列生成后下游步骤的期望输入列随之扩展。"""
    graph, records = await _with_time_feature()
    steps = inspect_run(graph, records).serving["steps"]
    assert steps[0]["operator"] == "time_feature"
    assert steps[0]["expected_input_columns"] == ["温度", "负荷"]
    assert steps[1]["expected_input_columns"] == ["温度", "负荷", "ts_hour"]


async def test_the_signature_lists_the_derived_column_apart() -> None:
    """验证模型签名单独列出派生列并声明需要时间戳。"""
    graph, records = await _with_time_feature()
    signature = inspect_run(graph, records).signature
    assert [item["key"] for item in signature["inputs"]] == ["温度", "负荷"]
    assert [item["key"] for item in signature["derived"]] == ["ts_hour"]
    assert signature["requires_timestamp"] is True


async def test_such_a_model_refuses_to_predict_without_a_moment() -> None:
    """验证需要时间戳的模型在未提供时刻时拒绝预测并报错。"""
    graph, records = await _with_time_feature()
    compiled = compile_model(inspect_run(graph, records).serving)
    assert compiled.requires_timestamp is True
    with pytest.raises(OperatorError, match="时刻"):
        compiled.predict([SAMPLE_TEMPERATURE, SAMPLE_LOAD])


async def test_with_a_moment_it_predicts_a_number() -> None:
    """验证需要时间戳的模型在提供时刻后可返回预测值。"""
    graph, records = await _with_time_feature()
    compiled = compile_model(inspect_run(graph, records).serving)
    got = compiled.predict(
        [SAMPLE_TEMPERATURE, SAMPLE_LOAD],
        datetime(2026, 1, 5, 1, 0, tzinfo=UTC),
    )
    assert got is not None


def _step_of(serving: dict[str, Any], operator: str) -> dict[str, Any]:
    """从发布产物中提取指定算子对应的步骤配置。

    Args: serving, operator。
    """
    for step in serving["steps"]:
        if step["operator"] == operator:
            return dict(step)
    raise AssertionError(f"发布件里没有 {operator} 这一步")

"""验证通道 B 二进制模型的发布校验、产物完整性与批量推理契约。

参见 docs/MODELING_PLATFORM_DESIGN.md D9 / D10。
"""

from dataclasses import replace
from datetime import datetime
from typing import Any

import pytest

from platform_server.apps.modeling.operators import OperatorError
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
    load,
    meta_of,
    model_key,
    run_key,
    seal,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.publish_service import (
    inspect_run,
    model_artifact,
)
from platform_server.apps.modeling.services.run_executor import (
    RunOutcome,
    execute_graph,
)
from platform_server.apps.modeling.services.serving import compile_model
from unit.modeling_fakes import (
    DirectRunner,
    edge,
    execution_of,
    linear_frame,
    linear_graph,
    node,
)

RUN_ID = "0198f0c0-0000-7000-8000-000000000001"  # 测试运行标识
MODEL_NODE = "m"  # 建模节点标识
SAMPLE_TEMPERATURE = 25.0  # 示例温度输入
SAMPLE_LOAD = 430.0  # 示例负荷输入


def _tree_graph() -> PipelineGraph:
    """构造树回归建模测试管线图。"""
    return PipelineGraph(
        nodes=[
            node(
                "s",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node("f", "fill_missing"),
            node("p", "split_dataset", target_column="能耗"),
            node(MODEL_NODE, "tree_regressor", n_estimators=12),
            node("e", "regression_metrics"),
        ],
        edges=[
            edge("e1", "s", "frame", "f", "frame"),
            edge("e2", "f", "frame", "p", "frame"),
            edge("e3", "p", "train", MODEL_NODE, "train"),
            edge("e4", "p", "test", MODEL_NODE, "test"),
            edge("e5", MODEL_NODE, "scored", "e", "scored"),
        ],
    )


async def _run() -> tuple[PipelineGraph, dict[str, NodeRecord], object]:
    """执行树回归管线并返回图、节点记录与还原后的模型。"""
    graph = _tree_graph()
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(120)})
    outcome = await execute_graph(graph, execution=execution)
    return graph, _records_of(outcome), _estimator_of(outcome)


def _records_of(outcome: RunOutcome) -> dict[str, NodeRecord]:
    """将运行结果转换为发布侧读取的节点记录映射。Args: outcome。"""
    return {
        item.node_id: NodeRecord(
            preview=dict(item.preview),
            fitted=item.fitted,
            io=dict(item.io),
            artifact=(
                None
                if item.artifact is None
                else meta_of(item.artifact, run_key(RUN_ID, item.node_id))
            ),
        )
        for item in outcome.nodes
    }


def _estimator_of(outcome: RunOutcome) -> object:
    """按加载路径还原运行结果中的二进制模型产物。Args: outcome。"""
    for item in outcome.nodes:
        if item.artifact is not None:
            return load(
                item.artifact.payload,
                digest=item.artifact.digest,
                format_version=item.artifact.format_version,
                runtime=item.artifact.runtime,
            )
    raise AssertionError("这次运行没有产出任何二进制产物")


async def test_a_tree_pipeline_publishes_and_really_predicts() -> None:
    """验证树回归管线可发布并使用还原模型完成预测。"""
    graph, records, estimator = await _run()
    verdict = inspect_run(graph, records, estimator)
    assert verdict.is_servable is True, verdict.reason
    got = compile_model(verdict.serving, estimator=estimator).predict(
        [SAMPLE_TEMPERATURE, SAMPLE_LOAD]
    )
    assert isinstance(got, float)


async def test_the_version_says_it_lives_in_the_binary_channel() -> None:
    """验证发布结论标记为二进制通道并附带产物元信息。"""
    graph, records, estimator = await _run()
    verdict = inspect_run(graph, records, estimator)
    assert verdict.channel == "binary"
    assert verdict.artifact["object_key"] == run_key(RUN_ID, MODEL_NODE)


async def test_a_run_without_its_artifact_is_refused() -> None:
    """验证缺少二进制产物时拒绝发布并说明原因。"""
    graph, records, _ = await _run()
    records[MODEL_NODE] = NodeRecord(
        preview=records[MODEL_NODE].preview,
        fitted=records[MODEL_NODE].fitted,
        io=records[MODEL_NODE].io,
        artifact=None,
    )
    verdict = inspect_run(graph, records, None)
    assert verdict.is_servable is False
    assert "二进制产物" in verdict.reason


async def test_a_missing_estimator_is_refused_not_crashed() -> None:
    """验证产物元信息存在但模型本体缺失时判定为不可服务。"""
    graph, records, _ = await _run()
    verdict = inspect_run(graph, records, None)
    assert verdict.is_servable is False
    assert "二进制产物" in verdict.reason


async def test_the_serving_json_carries_no_model_bytes() -> None:
    """验证二进制模型的可服务定义仅包含特征列序。"""
    graph, records, estimator = await _run()
    step = _model_step(inspect_run(graph, records, estimator).serving)
    assert list(step["fitted"]) == ["feature_keys"]


async def test_the_artifact_meta_is_found_before_inspection() -> None:
    """验证可在运行检查前提取模型节点产物元信息。"""
    graph, records, _ = await _run()
    assert model_artifact(graph, records)["object_key"] == run_key(
        RUN_ID, MODEL_NODE
    )


async def test_a_json_channel_pipeline_has_no_artifact() -> None:
    """验证 JSON 通道管线不产出二进制产物元信息。"""
    graph = linear_graph()
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(120)})
    records = _records_of(await execute_graph(graph, execution=execution))
    assert model_artifact(graph, records) == {}


async def test_compiling_without_the_body_says_so() -> None:
    """验证编译二进制模型时缺少本体抛出明确错误。"""
    graph, records, estimator = await _run()
    serving = inspect_run(graph, records, estimator).serving
    with pytest.raises(OperatorError, match="还没有加载进来"):
        compile_model(serving)


def test_a_tampered_artifact_is_refused() -> None:
    """验证字节被篡改的产物在摘要校验阶段被拒载。"""
    sealed = seal([1, 2, 3])
    with pytest.raises(ArtifactRejected, match="摘要"):
        load(
            sealed.payload + b"x",
            digest=sealed.digest,
            format_version=sealed.format_version,
            runtime=sealed.runtime,
        )


def test_the_model_key_is_built_from_the_version_id() -> None:
    """验证模型存储键由版本标识规范拼接而成。"""
    assert model_key(RUN_ID) == f"modeling/models/{RUN_ID}/model.pkl"


def _model_step(serving: dict[str, Any]) -> dict[str, Any]:
    """提取可服务定义中的建模步骤。Args: serving。"""
    for step in serving["steps"]:
        if step["operator"] == "tree_regressor":
            assert isinstance(step, dict)
            return step
    raise AssertionError("可服务表示里没有建模那一步")


async def test_batch_and_row_by_row_agree() -> None:
    """验证二进制模型的批量预测与逐行预测结果一致。"""
    graph, records, estimator = await _run()
    compiled = compile_model(
        inspect_run(graph, records, estimator).serving, estimator=estimator
    )
    rows: list[tuple[list[float | None], datetime | None]] = [
        ([20.0 + step, 400.0 + step * 3], None) for step in range(12)
    ]
    assert compiled.predict_many(rows) == [
        compiled.predict(args, at) for args, at in rows
    ]


async def test_a_row_with_a_missing_argument_stays_out_of_the_batch() -> None:
    """验证 2.0 格式模型在批量预测中将缺值行保留为 None。"""
    graph, records, estimator = await _run()
    serving = inspect_run(graph, records, estimator).serving
    serving["format_version"] = "2.0"
    compiled = compile_model(serving, estimator=estimator)
    answers = compiled.predict_many(
        [([None, 400.0], None), ([20.0, 400.0], None)]
    )
    assert answers[0] is None
    assert answers[1] is not None


async def test_binary_defaults_agree_for_single_and_batch_prediction() -> None:
    """验证带缺省填充的二进制模型在单行与批量预测下结果一致。"""
    graph = _tree_graph()
    graph.nodes[1] = node(
        "f", "fill_missing", strategy="constant", value=7.0, columns=["温度"]
    )
    frame = linear_frame(120)
    frame = replace(
        frame, rows=tuple((row[0], row[1], 1345.0) for row in frame.rows)
    )
    outcome = await execute_graph(
        graph, execution=execution_of(DirectRunner(), frames={"s": frame})
    )
    estimator = _estimator_of(outcome)
    verdict = inspect_run(graph, _records_of(outcome), estimator)
    compiled = compile_model(verdict.serving, estimator=estimator)
    assert compiled.predict([None, 400.0]) == pytest.approx(1345.0)
    assert compiled.predict([None, None]) is None
    assert compiled.predict_many(
        [([None, 400.0], None), ([25.0, 430.0], None), ([None, None], None)]
    ) == [pytest.approx(1345.0), pytest.approx(1345.0), None]


async def test_a_binary_model_wants_to_be_batched() -> None:
    """验证通道 B 模型声明支持批量预测。"""
    graph, records, estimator = await _run()
    compiled = compile_model(
        inspect_run(graph, records, estimator).serving, estimator=estimator
    )
    assert compiled.should_batch is True


async def test_a_json_model_does_not_ask_to_be_batched() -> None:
    """验证通道 A 模型声明不启用批量预测。"""
    graph = linear_graph()
    execution = execution_of(DirectRunner(), frames={"s": linear_frame(120)})
    records = _records_of(await execute_graph(graph, execution=execution))
    compiled = compile_model(inspect_run(graph, records).serving)
    assert compiled.should_batch is False

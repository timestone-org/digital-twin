"""发布签名与缺省推理一致，历史格式保留既有结果。"""

import math
import uuid

import pytest

from platform_server.apps.modeling.management_errors import (
    DeploymentSignatureChanged,
)
from platform_server.apps.modeling.models import ModelingModelVersion
from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    OperatorError,
)
from platform_server.apps.modeling.operators.transforms import ReplaceValues
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.management import DeploymentSwitchIn
from platform_server.apps.modeling.services.deployment_version_change import (
    require_compatible_version,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.input_defaults import (
    leading_frozen_defaults,
    leading_input_defaults,
)
from platform_server.apps.modeling.services.model_schema import build_schema
from platform_server.apps.modeling.services.promotion_validation import (
    _evaluate,
    _FrozenVersion,
    _prepare_evaluation,
    make_holdout,
)
from platform_server.apps.modeling.services.publish_service import (
    Publishable,
    inspect_run,
)
from platform_server.apps.modeling.services.run_executor import execute_graph
from platform_server.apps.modeling.services.serving import (
    SERVING_FORMAT_VERSION,
    compile_model,
)
from unit.modeling_fakes import (
    DirectRunner,
    edge,
    execution_of,
    linear_frame,
    linear_graph,
    node,
)


async def published_with_default() -> Publishable:
    """构造带默认填充值的已发布模型校验结果。"""
    graph = linear_graph()
    graph.nodes[1] = node(
        "f", "fill_missing", strategy="constant", value=7.0, columns=["温度"]
    )
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": linear_frame(120)}),
    )
    records = {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }
    verdict = inspect_run(graph, records)
    assert verdict.is_servable, verdict.reason
    return verdict


async def test_published_optional_input_uses_its_learned_default() -> None:
    """验证已发布的可选输入在缺失时采用学习到的默认值。"""
    verdict = await published_with_default()
    temperature = verdict.signature["inputs"][0]
    assert temperature["is_required"] is False
    assert temperature["default_on_missing"] == 7.0
    compiled = compile_model(verdict.serving)
    assert verdict.serving["format_version"] == "2.1"
    assert compiled.predict([None, 430.0]) == pytest.approx(1309.0)
    assert compiled.predict_many([([None, 430.0], None)]) == pytest.approx(
        [1309.0]
    )


async def test_new_signatures_describe_absent_and_explicit_null_inputs() -> (
    None
):
    """验证新签名明确描述输入缺失与显式空值的处理策略。"""
    signature = (await published_with_default()).signature
    assert signature["inputs"][0]["missing_policy"] == {
        "on_missing": "fitted_default",
        "on_null": "fitted_default",
    }
    assert signature["inputs"][1]["missing_policy"] == {
        "on_missing": "reject",
        "on_null": "return_null",
    }


def test_anomaly_signature_requires_inputs_despite_leading_fill() -> None:
    """验证异常检测签名即使前置填充仍将输入标记为必填。"""
    signature = build_schema(
        entry=[{"key": "电流"}, {"key": "频率"}],
        steps=[
            {"operator": "fill_missing", "fitted": {"电流": 7.0}},
            {"operator": "anomaly_distance", "fitted": {}},
        ],
        target={"key": "anomaly_score"},
        task="anomaly_detection",
    )
    for item in signature["inputs"]:
        assert item["is_required"] is True
        assert item["default_on_missing"] is None
        assert "missing_policy" not in item


@pytest.mark.parametrize("task", ["regression", "classification"])
def test_supervised_signatures_keep_fitted_default_policy(task: str) -> None:
    """验证有监督任务签名保留拟合默认值的缺失策略。

    Args: task。
    """
    signature = build_schema(
        entry=[{"key": "电流"}],
        steps=[{"operator": "fill_missing", "fitted": {"电流": 7.0}}],
        target={"key": "目标"},
        task=task,
    )
    item = signature["inputs"][0]
    assert item["is_required"] is False
    assert item["default_on_missing"] == 7.0
    assert item["missing_policy"] == {
        "on_missing": "fitted_default",
        "on_null": "fitted_default",
    }


def test_rule_signature_does_not_describe_predict_missing_policy() -> None:
    """验证规则计算签名不包含预测缺失策略描述。"""
    signature = build_schema(
        entry=[{"key": "能耗"}],
        steps=[{"operator": "energy_rules", "fitted": {}}],
        target={"key": "results", "dtype": "object"},
        task="rule_calculation",
    )
    assert signature["inputs"][0]["is_required"] is True
    assert signature["inputs"][0]["default_on_missing"] is None
    assert "missing_policy" not in signature["inputs"][0]


@pytest.mark.parametrize("format_version", ["1.0", "2.0"])
async def test_historical_formats_keep_null_results(
    format_version: str,
) -> None:
    """验证历史模型格式对空值输入保留原有空结果。

    Args: format_version。
    """
    serving = (await published_with_default()).serving
    serving["format_version"] = format_version
    serving["input_columns"] = ["温度", "负荷"]
    compiled = compile_model(serving)
    assert compiled.predict([None, 430.0]) is None
    assert compiled.predict([25.0, 430.0]) == pytest.approx(1345.0)
    assert compiled.predict_many(
        [([None, 430.0], None), ([25.0, 430.0], None)]
    ) == [None, pytest.approx(1345.0)]


async def test_uncovered_null_stays_null_and_present_zero_is_preserved() -> (
    None
):
    """验证未覆盖的空值保持为空且显式零值不被覆盖。"""
    compiled = compile_model((await published_with_default()).serving)
    assert compiled.predict([7.0, None]) is None
    assert compiled.predict([0.0, 430.0]) == pytest.approx(1295.0)
    assert compiled.predict_many(
        [([7.0, None], None), ([0.0, 430.0], None), ([None, 430.0], None)]
    ) == [None, pytest.approx(1295.0), pytest.approx(1309.0)]
    assert compiled.predict_many([]) == []


async def test_a_later_leading_fill_only_supplies_unfilled_inputs() -> None:
    """验证后续前置填充步骤仅补齐尚未有默认值的输入。"""
    serving = (await published_with_default()).serving
    later = {
        "operator": "fill_missing",
        "config": {},
        "fitted": {"温度": 9.0, "负荷": 11.0},
        "expected_input_columns": ["温度", "负荷"],
    }
    serving["steps"].insert(1, later)
    signature = build_schema(
        entry=[{"key": "温度"}, {"key": "负荷"}],
        steps=serving["steps"],
        target={"key": "能耗"},
        task="regression",
    )
    assert [item["default_on_missing"] for item in signature["inputs"]] == [
        7.0,
        11.0,
    ]
    compiled = compile_model(serving)
    assert compiled.predict([None, None]) == pytest.approx(52.0)
    assert compiled.predict_many([([None, None], None)]) == pytest.approx(
        [52.0]
    )


async def test_a_fill_after_preprocessing_does_not_supply_an_input() -> None:
    """验证位于预处理之后的填充步骤不会作为输入默认值。"""
    serving = (await published_with_default()).serving
    serving["steps"][:2] = reversed(serving["steps"][:2])
    signature = build_schema(
        entry=[{"key": "温度"}, {"key": "负荷"}],
        steps=serving["steps"],
        target={"key": "能耗"},
        task="regression",
    )
    assert all(item["is_required"] for item in signature["inputs"])
    compiled = compile_model(serving)
    assert compiled.predict([None, 430.0]) is None
    assert compiled.predict_many([([None, 430.0], None)]) == [None]


@pytest.mark.parametrize("invalid_default", [True, "7", None, float("inf")])
def test_invalid_fitted_defaults_never_make_inputs_optional(
    invalid_default: object,
) -> None:
    """验证无效的拟合默认值不会将输入变为可选。

    Args: invalid_default。
    """
    steps = [{"operator": "fill_missing", "fitted": {"x": invalid_default}}]
    signature = build_schema(
        entry=[{"key": "x"}], steps=steps, target={}, task="regression"
    )
    assert signature["inputs"][0]["is_required"] is True
    compiled = compile_model(
        {
            "format_version": SERVING_FORMAT_VERSION,
            "entry_columns": [{"key": "x"}],
            "steps": steps,
        }
    )
    assert compiled.predict([None]) is None
    assert compiled.predict_many([([None], None)]) == [None]


def test_replace_values_without_missing_blocks_following_fill() -> None:
    """验证未开启填充空值的数值替换阻断后续填充步骤作为入口默认值。"""
    steps: list[dict[str, object]] = [
        {
            "operator": "replace_values",
            "config": {
                "columns": ["x"],
                "match": 0.0,
                "replacement": 5.0,
                "should_include_missing": False,
            },
            "fitted": {},
        },
        {
            "operator": "fill_missing",
            "config": {"strategy": "constant", "value": 9.0, "columns": ["x"]},
            "fitted": {"x": 9.0},
        },
    ]
    signature = build_schema(
        entry=[{"key": "x"}], steps=steps, target={}, task="regression"
    )
    assert signature["inputs"][0]["is_required"] is True
    compiled = compile_model(
        {
            "format_version": SERVING_FORMAT_VERSION,
            "entry_columns": [{"key": "x"}],
            "steps": steps,
        }
    )
    assert compiled.predict([None]) is None


@pytest.mark.parametrize(
    "has_following_fill", [False, True], ids=["alone", "before-fill-missing"]
)
def test_frozen_replace_values_without_fitted_preserves_null_return(
    has_following_fill: bool,
) -> None:
    """验证已冻结但缺少 fitted 参数的数值替换保留历史空值返回行为。

    Args: has_following_fill。
    """
    steps: list[dict[str, object]] = [
        {
            "operator": "replace_values",
            "config": {
                "columns": ["x"],
                "match": 0.0,
                "replacement": 5.0,
                "should_include_missing": True,
            },
            "fitted": {},
        }
    ]
    if has_following_fill:
        steps.append(
            {
                "operator": "fill_missing",
                "config": {
                    "strategy": "constant",
                    "value": 9.0,
                    "columns": ["x"],
                },
                "fitted": {"x": 9.0},
            }
        )
    signature = build_schema(
        entry=[{"key": "x"}], steps=steps, target={}, task="regression"
    )
    assert signature["inputs"][0]["is_required"] is True
    compiled = compile_model(
        {
            "format_version": SERVING_FORMAT_VERSION,
            "entry_columns": [{"key": "x"}],
            "steps": steps,
        }
    )
    assert compiled.predict([None]) is None


def test_anomaly_ignores_leading_replace_values_missing_defaults() -> None:
    """验证异常检测签名即使前置开启空值填充的数值替换仍要求必填输入。"""
    signature = build_schema(
        entry=[{"key": "x"}],
        steps=[
            {
                "operator": "replace_values",
                "config": {
                    "columns": ["x"],
                    "match": 0.0,
                    "replacement": 5.0,
                    "should_include_missing": True,
                },
                "fitted": {"x": 5.0},
            },
            {"operator": "anomaly_distance", "fitted": {}},
        ],
        target={"key": "anomaly_score"},
        task="anomaly_detection",
    )
    assert signature["inputs"][0]["is_required"] is True
    assert signature["inputs"][0]["default_on_missing"] is None
    assert "missing_policy" not in signature["inputs"][0]


def _replace_version(identity: int, replacement: float) -> ModelingModelVersion:
    """构造带前置空值替换步骤的已发布回归版本。Args: identity, replacement。"""
    step: dict[str, object] = {
        "operator": "replace_values",
        "config": {
            "columns": ["x"],
            "match": 0.0,
            "replacement": replacement,
            "should_include_missing": True,
        },
        "fitted": {"x": replacement},
        "expected_input_columns": ["x"],
    }
    signature = build_schema(
        entry=[{"key": "x", "dtype": "number"}],
        steps=[step],
        target={"key": "y", "dtype": "number"},
        task="regression",
    )
    return ModelingModelVersion(
        id=uuid.UUID(int=identity),
        pipeline_id=uuid.UUID(int=99),
        task="regression",
        servable=True,
        feature_keys=["x"],
        target_key="y",
        signature_json=signature,
        serving_json={
            "format_version": SERVING_FORMAT_VERSION,
            "task": "regression",
            "entry_columns": [{"key": "x", "dtype": "number"}],
            "steps": [step],
        },
    )


def test_deployment_switch_checks_replace_values_constant_change() -> None:
    """验证固定空值替换值不变时换版兼容，替换值变更时要求显式确认。"""
    source = _replace_version(1, 5.0)
    same = _replace_version(2, 5.0)
    changed = _replace_version(3, 8.0)

    assert (
        require_compatible_version(
            source,
            same,
            DeploymentSwitchIn(expected_revision=1, model_version_id=same.id),
        )
        is None
    )
    with pytest.raises(DeploymentSignatureChanged):
        require_compatible_version(
            source,
            changed,
            DeploymentSwitchIn(
                expected_revision=1, model_version_id=changed.id
            ),
        )


@pytest.mark.parametrize(
    "bad_value",
    [True, "5", None, float("nan"), float("inf")],
    ids=["bool", "str", "none", "nan", "inf"],
)
def test_replace_values_validate_fitted_rejects_invalid_values(
    bad_value: object,
) -> None:
    """验证数值替换算子拒绝非法拟合参数值。Args: bad_value。"""
    with pytest.raises(OperatorError):
        ReplaceValues.validate_fitted({"x": bad_value})


def _missing_replace_frame() -> Frame:
    """构造含缺失值与精确匹配值的 60 行线性关系测试数据帧。"""
    rows: list[tuple[float | None, float, float]] = []
    for index in range(60):
        x2 = 20.0 if index in {5, 52, 55} else float(10 + (index % 7))
        if index in {5, 52, 55}:
            x1: float | None = None
            eff_x1 = 5.0
        elif index in {10, 54}:
            x1 = 0.0
            eff_x1 = 5.0
        else:
            x1 = float((index % 11) + 1)
            eff_x1 = x1
        rows.append((x1, x2, 2.0 * eff_x1 + x2 + 3.0))
    return Frame(
        columns=(
            FrameColumn(key="x1", name="特征1", dtype="number"),
            FrameColumn(key="x2", name="特征2", dtype="number"),
            FrameColumn(key="y", name="目标", dtype="number"),
        ),
        rows=tuple(rows),
        index=tuple(1_700_000_000_000 + index * 60_000 for index in range(60)),
    )


async def test_replace_values_missing_matches_serving_and_validation() -> None:
    """验证开启填充空值的数值替换在推理签名、单批预测与共同验证中与训练一致。"""
    source = _missing_replace_frame()
    graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="energy_h"),
            node(
                "r",
                "replace_values",
                columns=["x1"],
                match=0.0,
                replacement=5.0,
                should_include_missing=True,
            ),
            node(
                "p",
                "split_dataset",
                target_column="y",
                method="time_order",
                test_ratio=0.2,
            ),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sr", "s", "frame", "r", "frame"),
            edge("rp", "r", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    assert check_graph(graph) == []
    outcome = await execute_graph(
        graph,
        execution=execution_of(DirectRunner(), frames={"s": source}),
    )
    assert outcome.status == "succeeded"
    scored = next(
        item.frames["scored"] for item in outcome.nodes if item.node_id == "m"
    )
    assert scored.values_of("y_pred")[7] == pytest.approx(33.0)

    records = {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }
    verdict = inspect_run(graph, records)
    assert verdict.is_servable, verdict.reason
    assert verdict.serving["format_version"] == "2.1"
    x1_sig, x2_sig = verdict.signature["inputs"]
    assert x1_sig["is_required"] is False
    assert x1_sig["default_on_missing"] == 5.0
    assert x1_sig["missing_policy"] == {
        "on_missing": "fitted_default",
        "on_null": "fitted_default",
    }
    assert x2_sig["is_required"] is True

    model = compile_model(verdict.serving)
    assert model.predict([None, 20.0]) == pytest.approx(33.0)
    assert model.predict_many(
        [([None, 20.0], None), ([0.0, 20.0], None), ([5.0, 20.0], None)]
    ) == pytest.approx([33.0, 33.0, 33.0])

    holdout = make_holdout(graph, outcome, source)
    assert holdout is not None
    frozen = _FrozenVersion(dict(verdict.serving), None)
    count, old_mae, new_mae = _evaluate(
        _prepare_evaluation(frozen, frozen, holdout, "regression"), None, None
    )
    assert count >= 5
    assert old_mae == pytest.approx(0.0, abs=1e-6)
    assert new_mae == pytest.approx(0.0, abs=1e-6)


async def test_replace_values_empty_columns_missing_fills_all_inputs() -> None:
    """验证数值替换留空选列并开启空值填充时覆盖全部非目标数值输入。"""
    source = _missing_replace_frame()
    graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="energy_h"),
            node(
                "r",
                "replace_values",
                columns=[],
                match=0.0,
                replacement=5.0,
                should_include_missing=True,
            ),
            node("p", "split_dataset", target_column="y", method="time_order"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sr", "s", "frame", "r", "frame"),
            edge("rp", "r", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    outcome = await execute_graph(
        graph, execution=execution_of(DirectRunner(), frames={"s": source})
    )
    records = {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }
    verdict = inspect_run(graph, records)
    assert verdict.is_servable, verdict.reason
    assert all(
        item["is_required"] is False and item["default_on_missing"] == 5.0
        for item in verdict.signature["inputs"]
    )
    model = compile_model(verdict.serving)
    assert model.predict([None, None]) == pytest.approx(18.0)


async def test_non_leading_replace_values_missing_fills_mid_chain_nulls() -> (
    None
):
    """验证非链首开启空值填充的数值替换可正常加载并修补中间步骤产生的空值。"""
    rows: list[tuple[float, float, float]] = []
    for index in range(60):
        x2 = float(10 + (index % 7))
        if index in {5, 55}:
            x1 = -1.0
            eff_x1 = 5.0
        else:
            x1 = float((index % 5) + 1)
            eff_x1 = math.log(x1)
        rows.append((x1, x2, 2.0 * eff_x1 + x2 + 3.0))
    source = Frame(
        columns=(
            FrameColumn(key="x1", name="特征1", dtype="number"),
            FrameColumn(key="x2", name="特征2", dtype="number"),
            FrameColumn(key="y", name="目标", dtype="number"),
        ),
        rows=tuple(rows),
        index=tuple(1_700_000_000_000 + index * 60_000 for index in range(60)),
    )
    graph = PipelineGraph(
        nodes=[
            node("s", "ledger_source", table_code="energy_h"),
            node(
                "n",
                "numeric_transform",
                columns=["x1"],
                method="log",
                on_invalid="null",
            ),
            node(
                "r",
                "replace_values",
                columns=["x1"],
                match=-999.0,
                replacement=5.0,
                should_include_missing=True,
            ),
            node("p", "split_dataset", target_column="y", method="time_order"),
            node("m", "linear_regression"),
        ],
        edges=[
            edge("sn", "s", "frame", "n", "frame"),
            edge("nr", "n", "frame", "r", "frame"),
            edge("rp", "r", "frame", "p", "frame"),
            edge("pm1", "p", "train", "m", "train"),
            edge("pm2", "p", "test", "m", "test"),
        ],
    )
    outcome = await execute_graph(
        graph, execution=execution_of(DirectRunner(), frames={"s": source})
    )
    assert outcome.status == "succeeded"
    records = {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }
    verdict = inspect_run(graph, records)
    assert verdict.is_servable, verdict.reason
    assert all(
        item["is_required"] is True for item in verdict.signature["inputs"]
    )
    model = compile_model(verdict.serving)
    assert model.predict([None, 20.0]) is None
    assert model.predict([-1.0, 20.0]) == pytest.approx(33.0)


def test_malformed_replace_and_fill_configs_yield_no_verified_strategy() -> (
    None
):
    """验证畸形配置或替换值失配时不暴露可信缺省策略。"""
    assert (
        leading_input_defaults(
            [
                {
                    "operator": "replace_values",
                    "config": "bad",
                    "fitted": {"x": 1},
                }
            ]
        )
        == {}
    )
    assert (
        leading_input_defaults(
            [
                {
                    "operator": "replace_values",
                    "config": {"replacement": "not-a-float"},
                    "fitted": {"x": 1.0},
                }
            ]
        )
        == {}
    )
    mismatched_replace = leading_frozen_defaults(
        [
            {
                "operator": "replace_values",
                "config": {
                    "should_include_missing": True,
                    "replacement": 9.0,
                },
                "fitted": {"x": 5.0},
            }
        ]
    )
    assert mismatched_replace["x"].strategy is None

    invalid_fill = leading_frozen_defaults(
        [
            {
                "operator": "fill_missing",
                "config": {"strategy": "invalid"},
                "fitted": {"x": 5.0},
            }
        ]
    )
    assert invalid_fill["x"].strategy is None

    mismatched_fill = leading_frozen_defaults(
        [
            {
                "operator": "fill_missing",
                "config": {"strategy": "constant", "value": 9.0},
                "fitted": {"x": 5.0},
            }
        ]
    )
    assert mismatched_fill["x"].strategy is None

    non_dict_config = leading_frozen_defaults(
        [{"operator": "fill_missing", "config": "bad", "fitted": {"x": 5.0}}]
    )
    assert non_dict_config["x"].strategy is None

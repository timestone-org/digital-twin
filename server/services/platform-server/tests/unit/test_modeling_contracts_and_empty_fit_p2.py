"""验证建模发布契约、空拟合、公式形参规整、算子指标与换版兼容性。"""

import uuid
from datetime import UTC, datetime
from typing import Any
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import (
    FormulaCreateIn,
    FormulaParamSpec,
)
from platform_server.apps.modeling.models import (
    ModelingModelVersion,
    ModelingNodeRun,
    ModelingRun,
)
from platform_server.apps.modeling.operators import (
    ROLE_FEATURE,
    ROLE_TARGET,
    Frame,
    FrameColumn,
    registry,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.schemas.management import DeploymentSwitchIn
from platform_server.apps.modeling.services import (
    operator_results,
    report_budget,
)
from platform_server.apps.modeling.services.deployment_version_change import (
    require_compatible_version,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.formula_registration import (
    expression_of,
    param_names_of,
)
from platform_server.apps.modeling.services.model_schema import build_schema
from platform_server.apps.modeling.services.preview import (
    prepare_preview,
    summarize,
)
from platform_server.apps.modeling.services.publish_service import inspect_run
from platform_server.apps.modeling.services.run_executor import execute_graph
from platform_server.apps.modeling.services.serving import (
    SERVING_FORMAT_VERSION,
    compile_model,
)
from unit.modeling_fakes import DirectRunner, edge, execution_of, node


def _version_stub(
    feature_keys: list[str], inputs: list[dict[str, str]]
) -> ModelingModelVersion:
    """构造带指定特征键与输入签名的模型版本测试对象。

    Args: feature_keys, inputs。
    """
    return ModelingModelVersion(
        id=uuid.uuid4(),
        pipeline_id=uuid.uuid4(),
        version=1,
        name="测试模型",
        task="regression",
        servable=True,
        feature_keys=feature_keys,
        target_key="y",
        signature_json={"inputs": inputs},
    )


def test_formula_params_sanitize_bdm_long_labels_and_collisions() -> None:
    """验证公式注册参数名会对特殊字符、超长标签及重名执行规整去重。"""
    bdm_version = _version_stub(
        ["point:101", "a.b"],
        [
            {"key": "point:101", "label": "温度 (℃)"},
            {"key": "a.b", "label": "a" * 65},
        ],
    )
    params = param_names_of(bdm_version)
    assert params == ["point_101", "a_b"]
    created = FormulaCreateIn(
        code="fx_bdm_test",
        name="BDM模型",
        expression=expression_of("fx_bdm_test", params),
        params=[FormulaParamSpec(name=name, kind="column") for name in params],
    )
    assert len(created.params) == 2

    collision_version = _version_stub(
        ["a", "b", "c"],
        [
            {"key": "a", "label": "dup"},
            {"key": "b", "label": "dup"},
            {"key": "c", "label": "a"},
        ],
    )
    deduped = param_names_of(collision_version)
    assert len(set(deduped)) == 3
    assert deduped == ["a", "b", "a_2"]


def _node_run_row(
    run_id: uuid.UUID,
    node_id: str,
    operator: str,
    ordinal: int,
    metrics: dict[str, Any],
    report: dict[str, Any] | None,
) -> ModelingNodeRun:
    """构造节点运行记录测试对象。

    Args: run_id, node_id, operator, ordinal, metrics, report。
    """
    return ModelingNodeRun(
        id=uuid.uuid4(),
        run_id=run_id,
        node_id=node_id,
        operator=operator,
        alias=operator,
        ordinal=ordinal,
        status="succeeded",
        preview_json={"metrics": metrics},
        preview_truncated=False,
        report_json=report,
    )


async def test_operator_results_keeps_cross_validate_and_residual_max_abs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证算子结果查询保留交叉验证指标与最大绝对残差。Args: monkeypatch。"""
    frame = Frame(
        columns=(
            FrameColumn(key="x", name="x", dtype="number", role=ROLE_FEATURE),
            FrameColumn(key="y", name="y", dtype="number", role=ROLE_TARGET),
        ),
        rows=tuple(
            (float(i), float(i * 2 + (1 if i % 3 == 0 else 0)))
            for i in range(20)
        ),
        index=tuple(1700000000000 + i * 60000 for i in range(20)),
    )
    lr_op, _ = registry.build("linear_regression", {})
    lr_out = lr_op.run({"train": frame, "test": frame})
    cv_op, _ = registry.build("cross_validate", {"folds": 4})
    cv_out = cv_op.run({"model": lr_out["model"], "frame": frame})
    ra_op, _ = registry.build("residual_analysis", {})
    ra_out = ra_op.run({"scored": lr_out["scored"]})

    run_id = uuid.uuid4()
    run = ModelingRun(
        id=run_id,
        pipeline_id=uuid.uuid4(),
        status="succeeded",
        trigger="manual",
        row_count=20,
        source_truncated=False,
        is_keeping_frames=False,
        graph_snapshot={"nodes": [], "edges": []},
        created_by="tester",
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    rows = [
        _node_run_row(
            run_id,
            "cv",
            "cross_validate",
            0,
            prepare_preview(summarize(cv_out["metrics"])).content,
            report_budget.fit_report(cv_op.report()),
        ),
        _node_run_row(
            run_id,
            "ra",
            "residual_analysis",
            1,
            prepare_preview(summarize(ra_out["metrics"])).content,
            report_budget.fit_report(ra_op.report()),
        ),
    ]
    monkeypatch.setattr(
        operator_results.run_service,
        "require_run_graph_access",
        AsyncMock(return_value=(run, PipelineGraph())),
    )
    monkeypatch.setattr(
        operator_results.node_run_crud,
        "list_operator_results",
        AsyncMock(return_value=rows),
    )
    async with AsyncSession() as session:
        result = await operator_results.read_operator_results(
            session, run_id, can_read_hvac=True
        )
    by_id = {step.node_id: step.metrics for step in result.steps}
    for key in ("folds", "score_mean", "score_std", "score_worst"):
        assert f"metrics.{key}" in by_id["cv"]
    assert "metrics.residual_max_abs" in by_id["ra"]


def test_deployment_version_change_allows_median_fill_retrain_update() -> None:
    """验证仅中位数填充拟合值变化的重训版本允许兼容换版。"""
    pipeline_id = uuid.uuid4()

    def make_version(learned: float) -> ModelingModelVersion:
        """构造包含中位数填充与线性回归步骤的模型版本。Args: learned。"""
        steps: list[dict[str, Any]] = [
            {
                "operator": "fill_missing",
                "config": {
                    "strategy": "median",
                    "columns": ["x"],
                    "value": 0.0,
                    "on_all_null": "error",
                },
                "fitted": {"x": learned},
                "expected_input_columns": ["x"],
            },
            {
                "operator": "linear_regression",
                "config": {},
                "fitted": {"coef": {"x": 2.0}, "intercept": 0.0},
                "expected_input_columns": ["x"],
            },
        ]
        serving: dict[str, Any] = {
            "format_version": SERVING_FORMAT_VERSION,
            "task": "regression",
            "entry_columns": [{"key": "x", "dtype": "number"}],
            "steps": steps,
        }
        signature = build_schema(
            entry=[{"key": "x", "dtype": "number"}],
            steps=steps,
            target={"key": "y", "dtype": "number"},
            task="regression",
        )
        return ModelingModelVersion(
            id=uuid.uuid4(),
            pipeline_id=pipeline_id,
            version=1,
            name="v",
            task="regression",
            servable=True,
            feature_keys=["x"],
            target_key="y",
            serving_json=serving,
            signature_json=signature,
        )

    payload = DeploymentSwitchIn(
        model_version_id=uuid.uuid4(),
        expected_revision=1,
        is_signature_change_confirmed=False,
    )
    current = make_version(10.0)
    candidate = make_version(12.5)
    require_compatible_version(current, candidate, payload)
    assert candidate.pipeline_id == current.pipeline_id


def test_fill_missing_and_clip_outlier_accept_empty_fit() -> None:
    """验证跳过策略下缺失填充与异常裁剪接受空拟合结果并可服务预测。"""
    fill_op, fill_cfg = registry.build(
        "fill_missing",
        {"columns": ["a"], "strategy": "mean", "on_all_null": "skip"},
    )
    clip_op, clip_cfg = registry.build(
        "clip_outlier", {"columns": ["a"], "on_no_bound": "skip"}
    )
    assert fill_op.accepts_empty_fit(fill_cfg) is True
    assert clip_op.accepts_empty_fit(clip_cfg) is True

    fill_serving = {
        "format_version": SERVING_FORMAT_VERSION,
        "task": "regression",
        "entry_columns": [{"key": "a", "dtype": "number"}],
        "steps": [
            {
                "operator": "fill_missing",
                "config": {
                    "columns": ["a"],
                    "strategy": "mean",
                    "value": 0.0,
                    "on_all_null": "skip",
                },
                "fitted": {},
                "expected_input_columns": ["a"],
            },
            {
                "operator": "linear_regression",
                "config": {},
                "fitted": {"coef": {"a": 1.0}, "intercept": 0.0},
                "expected_input_columns": ["a"],
            },
        ],
    }
    compiled_fill = compile_model(fill_serving)
    assert compiled_fill.predict_many([([10.0], None), ([None], None)]) == [
        10.0,
        None,
    ]


async def test_pre_split_one_hot_and_cast_type_on_target_publish_cleanly() -> (
    None
):
    """验证切分前执行独热编码与目标列类型转换的流水线可正常发布预测。"""
    frame = Frame(
        columns=(
            FrameColumn(key="x", name="x", dtype="number"),
            FrameColumn(key="y_str", name="y_str", dtype="string"),
        ),
        rows=tuple((float(i), "0" if i < 5 else "1") for i in range(10)),
        index=tuple(1700000000000 + i * 60000 for i in range(10)),
    )
    graph = PipelineGraph(
        nodes=[
            node("src", "ledger_source", table_code="t1"),
            node("oh", "one_hot", columns=["y_str"]),
            node("cast", "cast_type", columns=["y_str"], to="number"),
            node(
                "spl",
                "split_dataset",
                target_column="y_str",
                method="random",
                test_ratio=0.2,
            ),
            node("mdl", "logistic_regression"),
        ],
        edges=[
            edge("e1", "src", "frame", "oh", "frame"),
            edge("e2", "oh", "frame", "cast", "frame"),
            edge("e3", "cast", "frame", "spl", "frame"),
            edge("e4", "spl", "train", "mdl", "train"),
            edge("e5", "spl", "test", "mdl", "test"),
        ],
    )
    outcome = await execute_graph(
        graph, execution=execution_of(DirectRunner(), frames={"src": frame})
    )
    assert outcome.status == "succeeded", [
        (item.node_id, item.error_text) for item in outcome.nodes
    ]
    records = {
        item.node_id: NodeRecord(
            preview=dict(item.preview), fitted=item.fitted, io=dict(item.io)
        )
        for item in outcome.nodes
    }
    verdict = inspect_run(graph, records)
    assert verdict.is_servable, verdict.reason
    assert compile_model(verdict.serving).predict([9.0]) == 1.0

"""工作流助手目录优先级、参数提示与扩展运行诊断证据测试。"""

import json
import uuid
from types import SimpleNamespace
from typing import Any, cast

from ai_assistant.apps.workflow.catalog import (
    OperatorPort,
    OperatorSpec,
    prompt_catalog,
)
from ai_assistant.apps.workflow.feedback import read_feedback
from ai_assistant.apps.workflow.schemas import (
    WorkflowGraph,
    WorkflowNode,
    WorkflowProposalIn,
)
from ai_assistant.apps.workflow.services import _model_prompt
from ai_assistant.upstream.platform import PlatformClient

_EXPECTED_DIAGNOSTIC_KEYS = (  # 必须保留的扩展诊断指标键
    "metrics.r2",
    "metrics.residual_mean",
    "metrics.residual_std",
    "metrics.cv_mean",
    "metrics.cv_std",
    "metrics.silhouette",
    "metrics.anomaly_rate",
    "metrics.f1_macro",
    "metrics.roc_auc",
    "frame.max_null_ratio",
    "report.train_r2",
    "report.test_r2",
    "report.alert_count",
)


def _spec(
    code: str,
    name: str,
    *,
    category: str = "model",
    schema: dict[str, Any] | None = None,
    flags: dict[str, Any] | None = None,
) -> OperatorSpec:
    """构造测试用算子规格。

    Args: code, name, category, schema, flags。
    """
    payload: dict[str, Any] = {
        "code": code,
        "name": name,
        "description": f"{name} 的用途说明",
        "category": category,
        "inputs": [
            OperatorPort(
                name="frame", contract="frame@v1", is_required=True
            ).model_dump()
        ],
        "outputs": [
            OperatorPort(
                name="frame", contract="frame@v1", is_required=False
            ).model_dump()
        ],
        "config_schema": schema
        or {
            "properties": {
                "mode": {
                    "type": "string",
                    "title": "模式",
                    "description": "fast=快速；accurate=精确",
                    "enum": ["fast", "accurate"],
                }
            }
        },
        **(flags or {}),
    }
    return OperatorSpec.model_validate(payload)


def test_prompt_catalog_prioritizes_requested_over_canvas() -> None:
    """验证目录裁剪时用户点名算子优先于画布既有算子展开详情。"""
    operators = [_spec(f"op_{i}", f"算子{i}") for i in range(20)]
    current = tuple(f"op_{i}" for i in range(12))

    result = prompt_catalog(operators, current, "请加入 op_18 处理", 24_000)

    assert result is not None
    by_code = {item["code"]: item for item in result}
    assert "config_schema" in by_code["op_18"]
    detailed_count = sum("config_schema" in item for item in result)
    assert detailed_count >= 13


def test_prompt_catalog_surfaces_modern_ml_and_diagnostic_operators() -> None:
    """验证目录裁剪按对话意图优先保留相关建模与诊断算子详情。"""
    filler = [_spec(f"filler_{i}", f"占位算子{i}") for i in range(12)]
    specials = [
        _spec("regression_model", "通用回归模型"),
        _spec("classification_model", "通用分类模型"),
        _spec("feature_importance", "特征重要性", category="evaluate"),
        _spec("cross_validate", "交叉验证", category="evaluate"),
    ]
    operators = [*filler, *specials]
    current = tuple(f"filler_{i}" for i in range(12))

    reg_catalog = prompt_catalog(
        operators, current, "把模型换成 xgboost 回归并看特征重要性", 24_000
    )
    assert reg_catalog is not None
    reg_by_code = {item["code"]: item for item in reg_catalog}
    assert "config_schema" in reg_by_code["regression_model"]
    assert "config_schema" in reg_by_code["feature_importance"]

    cls_catalog = prompt_catalog(
        operators, current, "需要多分类评估并做交叉验证", 24_000
    )
    assert cls_catalog is not None
    cls_by_code = {item["code"]: item for item in cls_catalog}
    assert "config_schema" in cls_by_code["classification_model"]
    assert "config_schema" in cls_by_code["cross_validate"]


def test_prompt_catalog_keeps_schema_hints_and_serving_flags() -> None:
    """验证目录输出保留参数提示字段与服务化标记并在紧预算下紧凑化。"""
    rich_schema: dict[str, Any] = {
        "properties": {
            "algorithm": {
                "type": "string",
                "title": "回归算法",
                "description": "ridge=岭回归；xgboost=梯度提升树回归",
                "enum": ["ridge", "xgboost"],
            },
            "alpha": {
                "type": "number",
                "title": "正则化强度",
                "description": "越大正则化越强，仅线性族生效",
                "x-dt-visible-when": {"algorithm": ["ridge"]},
            },
        }
    }
    spec = _spec(
        "lag_model",
        "窗口模型",
        schema=rich_schema,
        flags={
            "fit_required": True,
            "serving_enabled": False,
            "serving_window_required": True,
            "serving_channel": "none",
        },
    )

    full = prompt_catalog([spec], ("lag_model",), "", 5_000)
    assert full is not None
    entry = full[0]
    assert entry["fit_required"] is True
    assert entry["serving_enabled"] is False
    assert entry["serving_window_required"] is True
    props = cast("dict[str, Any]", entry["config_schema"])["properties"]
    assert props["algorithm"]["title"] == "回归算法"
    assert "xgboost" in props["algorithm"]["description"]
    assert props["alpha"]["x-dt-visible-when"] == {"algorithm": ["ridge"]}

    full_size = len(json.dumps(full, ensure_ascii=False, separators=(",", ":")))
    tight_budget = full_size - 30
    compact = prompt_catalog([spec], ("lag_model",), "", tight_budget)
    assert compact is not None
    assert "config_schema" in compact[0]
    assert (
        len(json.dumps(compact, ensure_ascii=False, separators=(",", ":")))
        <= tight_budget
    )


def test_model_prompt_matches_dialogue_and_fits_large_model_schema() -> None:
    """验证模型提示按对话匹配并完整容纳大型模型算子 Schema。"""
    algorithms = ["xgboost", "lightgbm", "catboost", "random_forest"]
    big_props = {
        f"param_{i}": {
            "type": "number",
            "title": f"超参数 {i}",
            "description": f"算法专用超参数 {i}，控制树深度与正则项",
            "x-dt-visible-when": {"algorithm": algorithms},
        }
        for i in range(30)
    }
    operators = [
        *(_spec(f"canvas_{i}", f"画布算子{i}") for i in range(16)),
        _spec(
            "regression_model",
            "通用回归模型",
            schema={"properties": big_props},
            flags={
                "fit_required": True,
                "serving_enabled": True,
                "serving_window_required": False,
            },
        ),
        *(_spec(f"other_{i}", f"其他算子{i}") for i in range(42)),
    ]
    nodes = [
        {"id": f"n{i}", "operator": f"canvas_{i}", "alias": "", "config": {}}
        for i in range(16)
    ]
    context: dict[str, object] = {
        "graph": {"nodes": nodes, "edges": []},
        "history": [],
        "question": "请改用 regression_model 的 xgboost 回归",
        "run_feedback": None,
    }
    relevant = tuple(f"canvas_{i}" for i in range(16))

    prompt = _model_prompt(context, operators, "系统说明", 32_768, relevant)
    payload = json.loads(prompt)
    by_code = {item["code"]: item for item in payload["operator_catalog"]}
    assert "config_schema" in by_code["regression_model"]
    assert by_code["regression_model"]["serving_enabled"] is True


def _diagnostic_step_payload(
    pipeline_id: uuid.UUID, run_id: uuid.UUID
) -> dict[str, Any]:
    """构造含扩展诊断指标的逐算子步骤响应。

    Args: pipeline_id, run_id。
    """
    step_metrics: dict[str, float | int] = {
        "z_extra_1": 1,
        "z_extra_2": 2,
        "z_extra_3": 3,
        "z_extra_4": 4,
        "z_extra_5": 5,
        "metrics.r2": 0.91,
        "metrics.residual_mean": 0.02,
        "metrics.residual_std": 1.4,
        "metrics.cv_mean": 0.88,
        "metrics.cv_std": 0.03,
        "metrics.silhouette": 0.64,
        "metrics.anomaly_rate": 0.04,
        "metrics.f1_macro": 0.85,
        "metrics.roc_auc": 0.93,
        "frame.max_null_ratio": 0.12,
        "report.train_r2": 0.96,
        "report.test_r2": 0.91,
        "report.alert_count": 2,
    }
    return {
        "run_id": str(run_id),
        "pipeline_id": str(pipeline_id),
        "status": "succeeded",
        "row_count": 200,
        "is_source_truncated": False,
        "steps": [
            {
                "node_id": "eval",
                "operator": "eval_op",
                "status": "succeeded",
                "duration_ms": 42,
                "has_preview": True,
                "is_preview_truncated": False,
                "is_metrics_truncated": False,
                "failure_category": None,
                "evaluation_sample_key": None,
                "metrics": step_metrics,
            }
        ],
    }


async def test_read_feedback_retains_extended_diagnostic_metrics() -> None:
    """验证读取反馈保留所有预期的扩展诊断指标。"""
    pipeline_id, run_id = uuid.uuid4(), uuid.uuid4()
    node = WorkflowNode(id="eval", operator="eval_op", alias="", config={})
    request = WorkflowProposalIn(
        pipeline_id=pipeline_id,
        run_id=run_id,
        prompt="分析评估结果",
        history=[],
        graph=WorkflowGraph(nodes=[node], edges=[]),
    )

    async def done_run(_h: object, _r: object) -> dict[str, Any]:
        """返回已完成的工作流运行摘要。Args: _h, _r。"""
        return {
            "pipeline_id": str(pipeline_id),
            "status": "succeeded",
            "graph": {"nodes": [node.model_dump()], "edges": []},
            "computation_key": "k1",
        }

    async def ok_steps(_h: object, _r: object) -> dict[str, Any]:
        """返回含扩展诊断指标的逐算子结果。Args: _h, _r。"""
        return _diagnostic_step_payload(pipeline_id, run_id)

    platform = cast(
        "PlatformClient",
        SimpleNamespace(
            workflow_run=done_run, workflow_operator_results=ok_steps
        ),
    )
    feedback = await read_feedback(platform, {}, request, run_id, "k1")
    assert feedback is not None
    operator_metrics = cast(
        "dict[str, dict[str, float | int]]",
        feedback.evidence["operator_metrics"],
    )["eval"]
    for key in _EXPECTED_DIAGNOSTIC_KEYS:
        assert key in operator_metrics

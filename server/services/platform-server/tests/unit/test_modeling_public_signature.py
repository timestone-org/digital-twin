"""对外签名提供任务、调用地址和输入参数，并保留冻结版本语义。"""

import pytest
from pydantic import ValidationError

from platform_server.apps.modeling.models import ModelingModelVersion
from platform_server.apps.modeling.schemas.signature import (
    OpenModelSignatureOut,
)
from platform_server.apps.modeling.services.open_model_service import (
    public_signature,
)


@pytest.mark.parametrize(
    ("task", "action"),
    [
        ("regression", "predict"),
        ("classification", "predict"),
        ("anomaly_detection", "detect"),
        ("rule_calculation", "calculate"),
    ],
)
def test_public_signature_identifies_task_and_strips_training_stats(
    task: str, action: str
) -> None:
    """验证公开签名暴露任务类型与调用地址并剔除训练统计信息。

    Args: task, action。
    """
    version = ModelingModelVersion(
        task=task,
        signature_json={
            "format_version": "1.0",
            "requires_timestamp": True,
            "inputs": [
                {
                    "key": "temperature",
                    "label": "温度",
                    "unit": "℃",
                    "dtype": "number",
                    "is_required": False,
                    "default_on_missing": 0.0,
                    "missing_policy": {
                        "on_missing": "fitted_default",
                        "on_null": "fitted_default",
                    },
                    "training_stats": {"min": 10, "max": 30},
                }
            ],
            "derived": [],
            "output": {"task": task, "key": "target", "dtype": "number"},
        },
    )
    result = public_signature(version, code="temperature-model")
    data = result.model_dump(exclude_unset=True)
    assert data["task"] == task
    assert data["invoke_url"] == (
        f"/api/v1/platform/open-models/temperature-model:{action}"
    )
    assert data["timestamp_key"] == "__ts__"
    assert result.inputs[0].default_on_missing == 0.0
    assert result.inputs[0].missing_policy is not None
    assert "training_stats" not in str(data)
    assert "training_stats" in version.signature_json["inputs"][0]


def test_legacy_signature_keeps_missing_policies_absent() -> None:
    """验证旧版签名不包含未设置的缺失策略字段。"""
    version = ModelingModelVersion(
        task="regression",
        signature_json={
            "inputs": [{"key": "x", "is_required": False}],
            "output": {"task": "regression"},
        },
    )
    data = public_signature(version, code="legacy").model_dump(
        exclude_unset=True
    )
    assert "missing_policy" not in data["inputs"][0]
    assert "default_on_missing" not in data["inputs"][0]
    assert data["timestamp_key"] is None


def test_empty_legacy_signature_still_exposes_the_pinned_task() -> None:
    """验证空旧版签名仍返回版本固定的任务类型。"""
    version = ModelingModelVersion(task="classification", signature_json={})
    result = public_signature(version, code="legacy")
    assert result.task == "classification"
    assert result.output.task == "classification"
    assert result.inputs == []


@pytest.mark.parametrize(
    "period",
    [
        {
            "kind": "fixed",
            "interval_ms": 1800000,
            "calendar_unit": None,
            "timezone": None,
        },
        {
            "kind": "calendar",
            "interval_ms": None,
            "calendar_unit": "month",
            "timezone": "Asia/Shanghai",
        },
    ],
)
def test_public_signature_exposes_the_frozen_data_period(
    period: dict[str, object],
) -> None:
    """验证公开签名保留冻结的数据周期描述。

    Args: period。
    """
    version = ModelingModelVersion(
        task="regression",
        signature_json={"data_period": period},
    )
    result = public_signature(version, code="period-model")
    assert result.model_dump(exclude_unset=True)["data_period"] == period


def test_legacy_signature_exposes_unknown_data_period() -> None:
    """验证旧版签名的数据周期返回空值。"""
    version = ModelingModelVersion(task="regression", signature_json={})
    data = public_signature(version, code="legacy").model_dump(
        exclude_unset=True
    )
    assert data["data_period"] is None


@pytest.mark.parametrize(
    "period",
    [
        {"kind": "fixed", "interval_ms": 0},
        {"kind": "fixed", "interval_ms": -1},
        {"kind": "calendar", "calendar_unit": "month", "timezone": ""},
        {"kind": "calendar", "calendar_unit": "year", "timezone": "UTC"},
    ],
)
def test_public_signature_rejects_invalid_data_period(
    period: dict[str, object],
) -> None:
    """验证公开签名拒绝非法的周期配置。

    Args: period。
    """
    version = ModelingModelVersion(
        task="regression", signature_json={"data_period": period}
    )
    with pytest.raises(ValidationError):
        public_signature(version, code="invalid-period")


def test_openapi_describes_data_period_as_a_nullable_typed_contract() -> None:
    """验证 OpenAPI 模式将数据周期声明为可空的类型联合。"""
    schema = OpenModelSignatureOut.model_json_schema()
    field = schema["properties"]["data_period"]
    assert field["anyOf"] == [
        {"$ref": "#/$defs/OpenModelFixedDataPeriodOut"},
        {"$ref": "#/$defs/OpenModelCalendarDataPeriodOut"},
        {"type": "null"},
    ]

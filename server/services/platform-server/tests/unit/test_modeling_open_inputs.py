"""模型预测输入保持数值类型，并显式携带时区。"""

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import cast

import pytest

from platform_server.apps.modeling.errors import PredictRequestInvalid
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelVersion,
)
from platform_server.apps.modeling.schemas import OpenModelPredictIn
from platform_server.apps.modeling.services import open_model_service
from platform_server.apps.modeling.services.open_model_service import (
    OpenModelDeps,
    ResolvedCall,
    _as_number,
    _row_moment,
    predict_and_record,
)

BAD_REQUEST = 400  # 非法预测请求 HTTP 状态码


@pytest.mark.parametrize("is_value", [True, False])
def test_prediction_numeric_column_rejects_boolean_values(
    is_value: bool,
) -> None:
    """验证数值输入列拒绝布尔值。Args: is_value。"""
    payload = OpenModelPredictIn.model_validate(
        {"rows": [{"temperature": is_value}]}
    )
    assert payload.rows[0]["temperature"] is is_value
    with pytest.raises(PredictRequestInvalid):
        _as_number(payload.rows[0]["temperature"], "temperature", 0)


@pytest.mark.parametrize("value", [0, 25, 25.5, None])
def test_prediction_input_preserves_numeric_and_null_values(
    value: int | float | None,
) -> None:
    """验证预测输入保留数值与空值。Args: value。"""
    payload = OpenModelPredictIn.model_validate(
        {"rows": [{"temperature": value}]}
    )
    assert payload.rows[0]["temperature"] == value


def test_prediction_does_not_coerce_a_numeric_string() -> None:
    """验证数值字符串不会被自动转型为数值。"""
    payload = OpenModelPredictIn.model_validate(
        {"rows": [{"temperature": "25.5"}]}
    )
    with pytest.raises(PredictRequestInvalid):
        _as_number(payload.rows[0]["temperature"], "temperature", 0)


@pytest.mark.parametrize(
    "value", [float("inf"), float("-inf"), float("nan"), 10**400]
)
def test_prediction_rejects_a_number_that_is_not_finite(
    value: float | int,
) -> None:
    """验证预测输入拒绝非有限数值。Args: value。"""
    payload = OpenModelPredictIn.model_validate({"rows": [{"x": value}]})
    with pytest.raises(PredictRequestInvalid):
        _as_number(payload.rows[0]["x"], "x", 0)


@pytest.mark.parametrize(
    "value",
    [
        "2026-11-04",
        "2026-11-04T00:00:00",
        "not-a-time",
        1793721600000,
    ],
)
def test_prediction_timestamp_rejects_missing_timezone(
    value: str | int,
) -> None:
    """验证缺少时区或非法格式的时间戳被拒绝。Args: value。"""
    with pytest.raises(PredictRequestInvalid):
        _row_moment({"__ts__": value}, 0)


@pytest.mark.parametrize(
    "value", ["2026-11-04T00:00:00Z", "2026-11-04T08:00:00+08:00"]
)
def test_prediction_timestamp_normalizes_explicit_offsets(value: str) -> None:
    """验证带显式时区偏移的时间戳会归一化为 UTC。Args: value。"""
    assert _row_moment({"__ts__": value}, 0) == datetime(
        2026, 11, 4, tzinfo=UTC
    )


def test_prediction_without_a_timestamp_preserves_missing_value() -> None:
    """验证缺省或空时间戳保持缺失。"""
    assert _row_moment({}, 0) is None
    assert _row_moment({"__ts__": None}, 0) is None


class OverflowingModel:
    """有限输入算出非有限结果的模型。"""

    def __init__(self, answers: list[float | None]) -> None:
        """初始化预设预测结果。Args: answers。"""
        self._answers = answers

    async def predict(self, *_: object) -> list[float | None]:
        """回预设的结果。Args: _。"""
        return self._answers


def resolved_call() -> ResolvedCall:
    """构造测试用已解析调用上下文。"""
    version = SimpleNamespace(
        task="regression",
        version=1,
        serving_channel="json",
        serving_json={},
        signature_json={"inputs": [{"key": "x", "is_required": True}]},
    )
    deployment = SimpleNamespace(
        id=uuid.uuid4(), code="model", max_rows_per_call=10
    )
    return ResolvedCall(
        deployment=cast("ModelingDeployment", deployment),
        version=cast("ModelVersion", version),
        user_id=uuid.uuid4(),
    )


@pytest.mark.parametrize("answer", [float("inf"), float("-inf"), float("nan")])
async def test_a_result_that_is_not_finite_is_a_recorded_failure(
    monkeypatch: pytest.MonkeyPatch, answer: float
) -> None:
    """验证非有限预测结果会报错并记录 400 状态。Args: monkeypatch, answer。"""
    recorded: list[int] = []

    deps = SimpleNamespace(
        inference=OverflowingModel([1.0, answer]), store=None
    )

    async def record(
        _deps: object,
        _resolved: object,
        _started: float,
        status: int,
        *_: object,
    ) -> None:
        """记录调用状态码。Args: _deps, _resolved, _started, status, _。"""
        recorded.append(status)

    monkeypatch.setattr(open_model_service, "record_call", record)
    with pytest.raises(PredictRequestInvalid, match="第 2 行"):
        await predict_and_record(
            deps=cast("OpenModelDeps", deps),
            resolved=resolved_call(),
            payload=OpenModelPredictIn.model_validate(
                {"rows": [{"x": 1.0}, {"x": 1e308}]}
            ),
        )
    assert recorded == [BAD_REQUEST]


async def test_a_blank_result_is_still_an_answer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证空预测值作为合法结果返回。Args: monkeypatch。"""

    deps = SimpleNamespace(inference=OverflowingModel([None, 2.5]), store=None)

    monkeypatch.setattr(open_model_service, "_warnings_of", lambda *_: [])
    answer = await open_model_service.predict(
        deps=cast("OpenModelDeps", deps),
        resolved=resolved_call(),
        payload=OpenModelPredictIn.model_validate(
            {"rows": [{"x": 1.0}, {"x": 2.0}]}
        ),
    )
    assert answer.predictions == [None, 2.5]

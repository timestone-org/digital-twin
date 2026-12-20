"""验证异常检测调用日志准确记录请求校验失败与缺失分数异常。"""

import uuid
from types import SimpleNamespace
from typing import Any, cast

import pytest

from platform_server.apps.modeling.errors import (
    DeploymentUnservable,
    PredictRequestInvalid,
)
from platform_server.apps.modeling.operators.anomaly import TASK_ANOMALY
from platform_server.apps.modeling.schemas.detection import OpenModelDetectIn
from platform_server.apps.modeling.services import detection
from platform_server.apps.modeling.services.open_model_service import (
    OpenModelDeps,
    ResolvedCall,
)


def _resolved(task: str) -> ResolvedCall:
    """构造指定任务类型的已解析调用上下文。Args: task。"""
    version = SimpleNamespace(
        task=task, signature_json={"inputs": [{"key": "温度"}]}, version=1
    )
    return ResolvedCall(
        deployment=cast("Any", SimpleNamespace(id=uuid.uuid4(), code="d")),
        version=cast("Any", version),
        user_id=uuid.uuid4(),
    )


@pytest.fixture
def recorded(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """捕获调用日志记录的 HTTP 状态码列表。Args: monkeypatch。"""
    statuses: list[int] = []

    async def record(
        deps: Any, resolved: Any, started: float, status: int, code: Any
    ) -> None:
        """记录单次调用状态码。Args: deps, resolved, started, status, code。"""
        del deps, resolved, started, code
        statuses.append(status)

    monkeypatch.setattr(detection.open_model_service, "record_call", record)
    return statuses


async def _detect(resolved: ResolvedCall, value: object) -> None:
    """以单行输入执行异常检测调用。Args: resolved, value。"""
    await detection.detect(
        deps=cast("OpenModelDeps", object()),
        resolved=resolved,
        payload=OpenModelDetectIn.model_validate({"rows": [{"温度": value}]}),
    )


async def test_a_rejected_row_is_recorded(recorded: list[int]) -> None:
    """验证请求行校验失败会被记录为 400 状态码。Args: recorded。"""
    with pytest.raises(PredictRequestInvalid):
        await _detect(_resolved(TASK_ANOMALY), "热")
    assert recorded == [400]


async def test_a_missing_score_is_not_recorded_as_success(
    recorded: list[int], monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证缺失检测分数时抛出不可服务异常并记录 410 状态码。

    Args: recorded, monkeypatch。
    """

    async def predicted(*args: Any, **kwargs: Any) -> object:
        """模拟返回空预测分数的推理结果。Args: args, kwargs。"""
        del args, kwargs
        return SimpleNamespace(model=None, predictions=[None], warnings=[])

    monkeypatch.setattr(detection.open_model_service, "predict", predicted)
    with pytest.raises(DeploymentUnservable):
        await _detect(_resolved(TASK_ANOMALY), 1.0)
    assert recorded == [410]

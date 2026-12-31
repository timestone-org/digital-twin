"""入参时间字段必须携带时区的校验契约测试。"""

import pytest
from pydantic import ValidationError

from platform_server.apps.hvac.schemas import (
    PredictIn,
    RecommendIn,
    StartupRebuildIn,
)

NAIVE = "2026-01-31T08:00:00"  # 不带时区的测试时刻字符串
AWARE = "2026-01-31T08:00:00Z"  # 带时区的测试时刻字符串


def test_a_predict_moment_without_a_timezone_is_rejected() -> None:
    """验证预测请求拒绝无时区时刻并接受带时区时刻。"""
    with pytest.raises(ValidationError):
        PredictIn.model_validate({"running_set": ["K11"], "at": NAIVE})
    accepted = PredictIn.model_validate({"running_set": ["K11"], "at": AWARE})
    assert accepted.at is not None
    assert accepted.at.tzinfo is not None


def test_a_recommend_moment_without_a_timezone_is_rejected() -> None:
    """验证推荐请求拒绝无时区时刻并接受带时区时刻。"""
    with pytest.raises(ValidationError):
        RecommendIn.model_validate({"at": NAIVE})
    assert RecommendIn.model_validate({"at": AWARE}).at is not None


@pytest.mark.parametrize("field", ["window_start", "window_end"])
def test_a_rebuild_bound_without_a_timezone_is_rejected(field: str) -> None:
    """验证重建窗口边界拒绝无时区时刻并接受带时区时刻。

    Args: field。
    """
    with pytest.raises(ValidationError):
        StartupRebuildIn.model_validate({field: NAIVE})
    assert StartupRebuildIn.model_validate({field: AWARE}) is not None

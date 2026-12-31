"""随机种子保存期上下界校验测试。"""

import pytest
from pydantic import ValidationError

from platform_server.apps.modeling.operators import registry

_TOO_BIG = 2**32  # 超出上限的随机种子


@pytest.mark.parametrize(
    "code", ["tree_regressor", "split_samples", "feature_importance"]
)
def test_an_oversized_seed_is_refused_at_save_time(code: str) -> None:
    """验证超界随机种子在保存期被拒绝。Args: code。"""
    with pytest.raises(ValidationError):
        registry.build(code, {"random_state": _TOO_BIG})


@pytest.mark.parametrize(
    "code", ["tree_regressor", "split_samples", "feature_importance"]
)
def test_the_largest_seed_is_accepted(code: str) -> None:
    """验证允许的最大随机种子被接受。Args: code。"""
    _, config = registry.build(code, {"random_state": _TOO_BIG - 1})
    assert getattr(config, "random_state") == _TOO_BIG - 1  # noqa: B009

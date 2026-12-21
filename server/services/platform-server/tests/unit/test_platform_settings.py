"""启动期校验：写错的值在启动时拒掉，不留到运行期才炸。"""

import pytest
from pydantic import ValidationError

from platform_server.settings import Settings
from unit.wiring_fakes import build_settings


def _with(**overrides: object) -> Settings:
    """基于默认配置覆盖指定字段构造实例。Args: overrides。"""
    fields = build_settings().model_dump()
    fields.update(overrides)
    return Settings(**fields)


def test_the_baseline_settings_construct() -> None:
    """验证基线配置可成功构造且角色取值合法。"""
    assert _with().app_role in {"api", "worker", "publisher"}


@pytest.mark.parametrize("role", ["api", "worker", "publisher"])
def test_every_known_role_is_accepted(role: str) -> None:
    """验证所有受支持的运行角色均可被接受。Args: role。"""
    assert _with(app_role=role).app_role == role


def test_a_mistyped_role_refuses_to_start() -> None:
    """验证非法运行角色配置在校验阶段被拒绝。"""
    with pytest.raises(ValidationError):
        _with(app_role="publsher")


@pytest.mark.parametrize(
    "field",
    ["acsource_timezone", "collect_bucket_timezone", "dataset_bucket_timezone"],
)
def test_a_mistyped_timezone_refuses_to_start(field: str) -> None:
    """验证非法时区名称在校验阶段被拒绝。Args: field。"""
    with pytest.raises(ValidationError, match="时区"):
        _with(**{field: "Asia/Shangai"})


def test_a_publish_budget_as_long_as_the_tick_refuses_to_start() -> None:
    """验证发布预算不小于周期时配置校验失败。"""
    with pytest.raises(ValidationError, match="ACPUBLISH"):
        _with(acpublish_budget_s=60.0, acpublish_interval_s=60.0)


def test_a_model_timeout_beyond_the_budget_refuses_to_start() -> None:
    """验证模型超时超出发布预算时配置校验失败。"""
    with pytest.raises(ValidationError, match="ACPUBLISH"):
        _with(acpublish_model_timeout_s=50.0, acpublish_budget_s=45.0)


@pytest.mark.parametrize(
    ("claim_idle", "prefetch", "timeout"),
    [
        (
            "acstartup_claim_idle_ms",
            "acstartup_prefetch",
            "acstartup_shard_timeout_s",
        ),
        (
            "acmodel_claim_idle_ms",
            "acmodel_prefetch",
            "acmodel_train_timeout_s",
        ),
        ("acdaily_claim_idle_ms", "acdaily_prefetch", "acdaily_timeout_s"),
    ],
)
def test_the_default_claim_threshold_outlasts_the_longest_hold(
    claim_idle: str, prefetch: str, timeout: str
) -> None:
    """验证默认认领门槛大于单批最长处理耗时。

    Args: claim_idle, prefetch, timeout。
    """
    fields = build_settings().model_dump()
    hold_ms = fields[prefetch] * fields[timeout] * 1000
    assert fields[claim_idle] > hold_ms


def test_realtime_timeout_default_outlasts_hub_downstream_sum() -> None:
    """验证实时通道默认超时大于下游耗时之和。"""
    assert Settings.model_fields["realtime_timeout_s"].default == 5.0
    assert _with().realtime_timeout_s > 4.0


def test_live_lookback_minutes_defaults_and_bounds() -> None:
    """验证空调实时回看窗口默认值及上下界校验。"""
    assert _with().acsource_live_lookback_minutes == 15
    configured = _with(acsource_live_lookback_minutes=25)
    assert configured.acsource_live_lookback_minutes == 25
    for invalid in (0, 121):
        with pytest.raises(ValidationError):
            _with(acsource_live_lookback_minutes=invalid)

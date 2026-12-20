"""开机事件抽取参数校验与配置指纹单元测试。"""

import pytest

from platform_server.apps.hvac.models import AcStartupBatch
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.services import ac_startup_rules
from platform_server.apps.hvac.services.ac_room_configuration import (
    BoundUnit,
    RoomConfiguration,
    legacy_startup_assessment,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules

DEFAULTS = ExtractionRules()  # 单测默认抽取规则


@pytest.mark.parametrize(
    "field",
    [
        "cold_off_minutes",
        "combination_window_minutes",
        "compliance_frames",
        "compliance_cap_minutes",
        "max_gap_minutes",
        "idle_lookback_minutes",
    ],
)
def test_rules_reject_a_non_positive_value(field: str) -> None:
    """验证分钟数规则参数拒绝非正整数值。

    Args: field。
    """
    with pytest.raises(ValueError, match=field):
        ExtractionRules(**{field: 0})


def test_the_cold_start_switch_is_not_a_minute_count() -> None:
    """验证关闭冷启动开关不受正整数校验限制。"""
    assert ExtractionRules(is_cold_start_required=False).cold_off_minutes == 30


def test_the_default_fingerprint_is_pinned() -> None:
    """验证默认抽取规则指纹与固定期望值一致。"""
    assert DEFAULTS.fingerprint() == (
        "71f6875b36b883c69479fc27287cc749" "66d0f12f27fa764d5cfee1a872d0ae71"
    )


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("cold_off_minutes", 31),
        ("combination_window_minutes", 11),
        ("compliance_frames", 2),
        ("compliance_cap_minutes", 120),
        ("max_gap_minutes", 4),
        ("is_cold_start_required", False),
        ("idle_lookback_minutes", 721),
    ],
)
def test_the_fingerprint_changes_with_every_rule_value(
    field: str, value: int | bool
) -> None:
    """验证任一规则参数变化都会改变指纹。

    Args: field, value。
    """
    assert ExtractionRules(**{field: value}).fingerprint() != (
        DEFAULTS.fingerprint()
    )


def test_the_fingerprint_changes_with_the_logic_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证抽取逻辑版本变化会改变指纹。

    Args: monkeypatch。
    """
    before = ExtractionRules().fingerprint()
    monkeypatch.setattr(
        ac_startup_rules,
        "LOGIC_VERSION",
        ac_startup_rules.LOGIC_VERSION + 1,
    )
    assert ExtractionRules().fingerprint() != before


def test_the_fingerprint_is_stable_for_the_same_rules() -> None:
    """验证相同规则参数生成的指纹保持稳定。"""
    assert ExtractionRules(cold_off_minutes=45).fingerprint() == (
        ExtractionRules(cold_off_minutes=45).fingerprint()
    )


def test_only_the_unassessed_outcome_revision_preserves_the_v3_fingerprint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证仅未评估结果修订保留 v3 指纹，更高逻辑版本会改变指纹。

    Args: monkeypatch。
    """
    monkeypatch.setattr(ac_startup_rules, "LOGIC_VERSION", 3)
    v3 = DEFAULTS.fingerprint()
    monkeypatch.setattr(ac_startup_rules, "LOGIC_VERSION", 4)
    assert DEFAULTS.fingerprint() == v3
    monkeypatch.setattr(ac_startup_rules, "LOGIC_VERSION", 5)
    assert DEFAULTS.fingerprint() != v3


@pytest.mark.parametrize(
    ("version", "should_project"),
    [(2, False), (3, True), (4, True), (5, True), (6, False)],
)
def test_legacy_startup_assessment_projects_v3_through_current_only(
    version: int, should_project: bool
) -> None:
    """验证仅 v3 至当前版本的旧批次允许投影未评估事件。

    Args: version, should_project。
    """
    configuration = RoomConfiguration(
        units=(BoundUnit(RoomUnit(serial="K11", bands={}), "KTStartData_K11"),),
        members=("K11",),
        timezone="Asia/Shanghai",
        rules_fingerprint=DEFAULTS.fingerprint(),
        rules=DEFAULTS,
    )
    batch = AcStartupBatch(
        params_fingerprint=configuration.fingerprint(),
        logic_version=version,
    )
    assert (legacy_startup_assessment(batch, configuration) is not None) is (
        should_project
    )

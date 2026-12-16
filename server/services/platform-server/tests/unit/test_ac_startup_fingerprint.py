"""抽取参数的校验与指纹用例。

指纹是「这份数据按哪套规则算的」的唯一凭据：它该动而不动，页面就不会提醒
重算，而库里那批事件已经不是当前规则的产物了。
"""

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

DEFAULTS = ExtractionRules()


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
    """每个分钟数参数都必须是正整数，0 与负数直接拒绝。"""
    with pytest.raises(ValueError, match=field):
        ExtractionRules(**{field: 0})


def test_the_cold_start_switch_is_not_a_minute_count() -> None:
    """开关不参与正整数校验，关掉它不该被当成非法取值。"""
    assert ExtractionRules(is_cold_start_required=False).cold_off_minutes == 30


def test_the_default_fingerprint_is_pinned() -> None:
    """默认规则 + `LOGIC_VERSION` 的指纹钉成字面量：它一变就该全量重算。"""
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
    """任何一个参数改了取值，指纹都必须变——不然页面不会提醒重算。"""
    assert ExtractionRules(**{field: value}).fingerprint() != (
        DEFAULTS.fingerprint()
    )


def test_the_fingerprint_changes_with_the_logic_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """抽取逻辑改了、参数没改时，靠 `LOGIC_VERSION` 让指纹动起来。"""
    before = ExtractionRules().fingerprint()
    monkeypatch.setattr(
        ac_startup_rules,
        "LOGIC_VERSION",
        ac_startup_rules.LOGIC_VERSION + 1,
    )
    assert ExtractionRules().fingerprint() != before


def test_the_fingerprint_is_stable_for_the_same_rules() -> None:
    """同一套取值永远算出同一个指纹，否则每次启动都提醒重算。"""
    assert ExtractionRules(cold_off_minutes=45).fingerprint() == (
        ExtractionRules(cold_off_minutes=45).fingerprint()
    )


def test_only_the_unassessed_outcome_revision_preserves_the_v3_fingerprint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
    """升级到 v5 后，带有效快照的 v3 旧批次仍按 ADR-0014 投影未评估事件。"""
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

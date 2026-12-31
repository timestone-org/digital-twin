"""运行参数取值校验与默认值叠加覆盖行合并契约测试。"""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from lib.errors import ValidationFailed
from platform_server.apps.runtime_params import catalog
from platform_server.apps.runtime_params.errors import RuntimeParamUnknown
from platform_server.apps.runtime_params.models import RuntimeParamOverride
from platform_server.apps.runtime_params.services import param_service
from unit.test_runtime_params_catalog import build_settings

CHANGED_AT = datetime(2026, 8, 14, 3, 0, tzinfo=UTC)  # 示例变更时间戳
WINDOW_KEY = "publish_window_ms"  # 整数型参数键样本
RECONCILE_KEY = "publish_reconcile_interval_s"  # 浮点型参数键样本


def spec_of(key: str) -> catalog.ParamSpec:
    """取一项登记信息，取不到就让用例直接失败。

    Args: key。
    """
    spec = catalog.spec_of(catalog.SECTION_DASHBOARD, key)
    assert spec is not None
    return spec


def row_of(key: str, value: Any, previous: Any = None) -> RuntimeParamOverride:
    """造一行覆盖，不挂会话。

    Args: key, value, previous。
    """
    return RuntimeParamOverride(
        section=catalog.SECTION_DASHBOARD,
        key=key,
        value_json=value,
        previous_value_json=previous,
        updated_by="操作员",
        updated_at=CHANGED_AT,
    )


def test_an_integer_knob_takes_an_integer() -> None:
    """验证整数参数接受合法整数值。"""
    assert param_service.validated(spec_of(WINDOW_KEY), 2000) == 2000


def test_an_integer_knob_rejects_a_decimal() -> None:
    """验证整数参数拒绝浮点小数值。"""
    with pytest.raises(ValidationFailed):
        param_service.validated(spec_of(WINDOW_KEY), 2000.5)


def test_a_decimal_knob_takes_a_decimal() -> None:
    """验证浮点参数接受合法小数值。"""
    assert param_service.validated(spec_of(RECONCILE_KEY), 7.5) == 7.5


def test_a_boolean_is_not_a_number() -> None:
    """验证数值参数拒绝布尔值输入。"""
    with pytest.raises(ValidationFailed):
        param_service.validated(spec_of(WINDOW_KEY), True)


def test_a_value_below_the_minimum_is_turned_away() -> None:
    """验证低于下界的参数值被拒绝。"""
    with pytest.raises(ValidationFailed):
        param_service.validated(spec_of(WINDOW_KEY), 1)


def test_a_value_above_the_maximum_is_turned_away() -> None:
    """验证高于上界的参数值被拒绝。"""
    with pytest.raises(ValidationFailed):
        param_service.validated(spec_of(WINDOW_KEY), 10_000_000)


def test_the_boundaries_themselves_are_accepted() -> None:
    """验证恰好落在上下界的参数值均被接受。"""
    spec = spec_of(WINDOW_KEY)
    assert param_service.validated(spec, spec.minimum) == spec.minimum
    assert param_service.validated(spec, spec.maximum) == spec.maximum


def test_a_stored_boolean_is_not_read_back_as_a_number() -> None:
    """验证已存储的布尔值不会被数值参数读取。"""
    assert param_service.stored_value(spec_of(WINDOW_KEY), True) is None


def test_a_stored_string_is_not_read_back_as_a_number() -> None:
    """验证已存储的字符串不会被数值参数读取。"""
    assert param_service.stored_value(spec_of(WINDOW_KEY), "2000") is None


def test_a_stored_integer_survives_the_round_trip() -> None:
    """验证已存储的整数值能够原样读回。"""
    assert param_service.stored_value(spec_of(WINDOW_KEY), 2000) == 2000


def test_a_switch_only_reads_back_booleans() -> None:
    """验证开关参数仅读取布尔值而忽略整数值。"""
    switch = _switch_spec()
    assert param_service.stored_value(switch, True) is True
    assert param_service.stored_value(switch, 1) is None


def test_a_switch_rejects_numbers_on_write() -> None:
    """验证开关参数写入时拒绝数值并接受布尔值。"""
    switch = _switch_spec()
    with pytest.raises(ValidationFailed):
        param_service.validated(switch, 1)
    assert param_service.validated(switch, False) is False


def _switch_spec() -> catalog.ParamSpec:
    """返回归档开关参数登记项。"""
    spec = catalog.spec_of(catalog.SECTION_ARCHIVE, "enabled")
    assert spec is not None
    return spec


def test_without_an_override_the_environment_default_wins() -> None:
    """验证无覆盖记录时生效值为环境默认值。"""
    settings = build_settings()
    current = param_service.effective_of(
        spec_of(WINDOW_KEY), settings=settings, row=None
    )
    assert current.value == settings.publish_window_ms
    assert current.updated_at is None


def test_an_override_row_wins_over_the_environment_default() -> None:
    """验证存在合法覆盖记录时覆盖环境默认值。"""
    settings = build_settings()
    current = param_service.effective_of(
        spec_of(WINDOW_KEY), settings=settings, row=row_of(WINDOW_KEY, 2500)
    )
    assert current.value == 2500
    assert current.updated_at == CHANGED_AT
    assert current.updated_by == "操作员"


def test_an_unreadable_override_falls_back_to_the_default() -> None:
    """验证覆盖记录格式异常时回退到环境默认值。"""
    settings = build_settings()
    current = param_service.effective_of(
        spec_of(WINDOW_KEY),
        settings=settings,
        row=row_of(WINDOW_KEY, "很快"),
    )
    assert current.value == settings.publish_window_ms
    assert current.updated_at is None


def test_the_descriptor_shows_both_the_effective_value_and_the_default() -> (
    None
):
    """验证输出描述符同时包含生效值、默认值与覆盖标记。"""
    settings = build_settings()
    item = param_service.to_param_out(
        spec_of(WINDOW_KEY), settings=settings, row=row_of(WINDOW_KEY, 2500)
    )
    assert item.value == 2500
    assert item.default_value == settings.publish_window_ms
    assert item.is_overridden
    assert item.env_name == "PLATFORM_PUBLISH_WINDOW_MS"


def test_an_untouched_item_is_not_marked_as_overridden() -> None:
    """验证未覆盖参数项不会标记为已覆盖。"""
    item = param_service.to_param_out(
        spec_of(WINDOW_KEY), settings=build_settings(), row=None
    )
    assert not item.is_overridden
    assert item.updated_by is None


def test_an_unknown_section_is_turned_away() -> None:
    """验证未知参数分组会触发未找到异常。"""
    with pytest.raises(RuntimeParamUnknown):
        param_service.require_specs("opcua")


def test_an_unknown_key_is_turned_away() -> None:
    """验证未知参数键会触发未找到异常。"""
    with pytest.raises(RuntimeParamUnknown):
        param_service.require_spec(catalog.SECTION_DASHBOARD, "postgres_host")


def test_the_descriptor_shows_what_the_value_was_before() -> None:
    """验证覆盖后输出描述符保留变更前数值。"""
    item = param_service.to_param_out(
        spec_of(WINDOW_KEY),
        settings=build_settings(),
        row=row_of(WINDOW_KEY, 2500, 1000),
    )
    assert item.previous_value == 1000


def test_an_untouched_item_has_no_value_from_before() -> None:
    """验证未覆盖参数项不存在变更前数值。"""
    item = param_service.to_param_out(
        spec_of(WINDOW_KEY), settings=build_settings(), row=None
    )
    assert item.previous_value is None


def test_every_item_carries_the_code_needed_to_write_it() -> None:
    """验证输出描述符携带对应写权限码。"""
    item = param_service.to_param_out(
        spec_of(WINDOW_KEY), settings=build_settings(), row=None
    )
    assert item.write_code == "dashboard:edit"


def test_the_bounds_travel_with_the_value() -> None:
    """验证输出描述符携带参数声明的上下界。"""
    spec = spec_of(WINDOW_KEY)
    item = param_service.to_param_out(spec, settings=build_settings(), row=None)
    assert (item.minimum, item.maximum) == (spec.minimum, spec.maximum)


def test_a_name_snapshot_is_visible_only_for_the_current_write() -> None:
    """验证操作者名称快照仅在其对应当前写入时刻时可见。"""
    row = row_of(WINDOW_KEY, 1500)
    row.updated_by_name = "signed_operator"
    row.updated_by_name_at = CHANGED_AT
    settings = build_settings()
    spec = spec_of(WINDOW_KEY)
    current = param_service.to_param_out(spec, settings=settings, row=row)
    assert current.updated_by_name == "signed_operator"
    row.updated_at = CHANGED_AT + timedelta(seconds=1)
    current = param_service.to_param_out(spec, settings=settings, row=row)
    assert current.updated_by == row.updated_by
    assert current.updated_by_name is None

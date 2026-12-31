"""运行参数目录的键映射、作用域划分、范围边界与写权限一致性测试。"""

from typing import Any

import pytest
from pydantic import SecretStr, ValidationError

from lib.errors import ValidationFailed
from platform_server import settings as platform_settings
from platform_server.apps.collect.catalog import (
    COLLECT_MANAGE,
    COLLECT_VIEW,
)
from platform_server.apps.dashboard.catalog import (
    DASHBOARD_EDIT,
    DASHBOARD_VIEW,
)
from platform_server.apps.dataset.catalog import (
    DATASET_MANAGE,
    DATASET_VIEW,
)
from platform_server.apps.runtime_params import catalog
from platform_server.apps.runtime_params.catalog import env_name_of
from platform_server.apps.runtime_params.services import param_service
from platform_server.settings import PUBLISH_MAX_ITEMS_CEILING, Settings

PLACEHOLDER = "catalog-test"  # 配置字段占位值


def base_fields() -> dict[str, Any]:
    """一份能构造出配置的最小字段集，不连任何依赖。"""
    return {
        "postgres_host": PLACEHOLDER,
        "postgres_user": PLACEHOLDER,
        "postgres_password": SecretStr(PLACEHOLDER),
        "postgres_db": PLACEHOLDER,
        "sqlserver_host": PLACEHOLDER,
        "sqlserver_user": PLACEHOLDER,
        "sqlserver_password": SecretStr(PLACEHOLDER),
        "sqlserver_database": PLACEHOLDER,
        "redis_host": PLACEHOLDER,
        "edge_signing_secret": SecretStr("x" * 32),
        "edge_service_key": SecretStr("y" * 32),
        "collect_credential_secret": SecretStr("c" * 32),
        "objectstore_endpoint": "http://placeholder:9000",
        "objectstore_bucket": PLACEHOLDER,
        "objectstore_access_key": SecretStr(PLACEHOLDER),
        "objectstore_secret_key": SecretStr("z" * 12),
    }


def build_settings(**overrides: Any) -> Settings:
    """一份能构造出来的配置，可按需覆盖个别字段。

    Args: overrides。
    """
    return Settings(**{**base_fields(), **overrides})


def test_the_dashboard_section_is_written_with_the_dashboard_edit_code() -> (
    None
):
    """验证大屏参数分组绑定大屏编辑权限码。"""
    written = catalog.SECTION_WRITE_CODES[catalog.SECTION_DASHBOARD]
    assert written == DASHBOARD_EDIT


def test_the_restated_view_code_matches_the_dashboard_module() -> None:
    """验证参数目录复述的大屏查看权限码与模块定义一致。"""
    assert catalog.DASHBOARD_VIEW == DASHBOARD_VIEW


def test_the_restated_collect_codes_match_the_collect_module() -> None:
    """验证参数目录复述的采集权限码与模块定义一致。"""
    assert catalog.COLLECT_MANAGE == COLLECT_MANAGE
    assert catalog.COLLECT_VIEW == COLLECT_VIEW


def test_the_collect_scope_is_written_with_the_collect_manage_code() -> None:
    """验证采集作用域分组均绑定采集管理权限码。"""
    for name in catalog.COLLECT_SCOPE:
        assert catalog.SECTION_WRITE_CODES[name] == COLLECT_MANAGE


def test_the_scopes_partition_the_catalog() -> None:
    """验证各作用域与模块路由完整且不重复地覆盖全部参数分组。"""
    scoped = [
        *catalog.DASHBOARD_SCOPE,
        *catalog.COLLECT_SCOPE,
        *catalog.DATASET_SCOPE,
        *catalog.MODULE_ROUTES,
    ]
    assert sorted(scoped) == sorted(catalog.sections())
    assert len(scoped) == len(set(scoped))


def test_the_restated_dataset_codes_match_the_dataset_module() -> None:
    """验证参数目录复述的台账权限码与模块定义一致。"""
    assert catalog.DATASET_MANAGE == DATASET_MANAGE
    assert catalog.DATASET_VIEW == DATASET_VIEW


def test_the_dataset_scope_is_written_with_the_dataset_manage_code() -> None:
    """验证台账作用域分组均绑定台账管理权限码。"""
    for name in catalog.DATASET_SCOPE:
        assert catalog.SECTION_WRITE_CODES[name] == DATASET_MANAGE


def test_every_dataset_spec_reads_the_field_that_its_key_names() -> None:
    """验证台账参数项读取器对应配置对象上的同名字段。"""
    settings = build_settings()
    mismatched = [
        spec.key
        for name in catalog.DATASET_SCOPE
        for spec in catalog.specs_of(name) or ()
        if spec.read(settings) != getattr(settings, spec.key)
    ]
    assert mismatched == []


def test_the_dataset_switch_is_dangerous_in_the_off_direction() -> None:
    """验证台账采集开关的危险方向为关闭。"""
    spec = catalog.spec_of(catalog.SECTION_DATASET, "dataset_enabled")
    assert spec is not None
    assert spec.danger == catalog.DANGER_OFF
    assert spec.kind == catalog.SWITCH_KIND


def test_the_retention_switch_is_dangerous_in_the_on_direction() -> None:
    """验证台账保留清理开关的危险方向为开启。"""
    spec = catalog.spec_of(catalog.SECTION_DATASET, "dataset_retention_enabled")
    assert spec is not None
    assert spec.danger == catalog.DANGER_ON
    assert spec.kind == catalog.SWITCH_KIND
    other = catalog.spec_of(catalog.SECTION_DATASET, "dataset_enabled")
    assert other is not None
    assert other.danger != spec.danger


def test_the_retention_period_stays_inside_what_its_lease_can_outlive() -> None:
    """验证台账保留周期上限小于其租约有效期。"""
    spec = catalog.spec_of(
        catalog.SECTION_DATASET, "dataset_retention_interval_s"
    )
    assert spec is not None
    assert spec.maximum < build_settings().dataset_retention_lease_ttl_s


def test_the_dataset_env_names_are_the_ones_the_design_doc_lists() -> None:
    """验证台账分组推导出的环境变量名集合与契约一致。"""
    names = {
        env_name_of(spec)
        for spec in catalog.specs_of(catalog.SECTION_DATASET) or ()
    }
    assert names == {
        "PLATFORM_DATASET_ENABLED",
        "PLATFORM_DATASET_INTERVAL_S",
        "PLATFORM_DATASET_RECOMPUTE_TAIL_BUCKETS",
        "PLATFORM_DATASET_MAX_BUCKETS_PER_TICK",
        "PLATFORM_DATASET_TABLE_TIMEOUT_S",
        "PLATFORM_DATASET_RETENTION_ENABLED",
        "PLATFORM_DATASET_RETENTION_INTERVAL_S",
        "PLATFORM_DATASET_RETENTION_MAX_ROWS_PER_RUN",
        "PLATFORM_DATASET_RETENTION_TABLE_TIMEOUT_S",
    }


def test_every_section_has_a_write_code() -> None:
    """验证每个参数分组都登记了写权限码。"""
    missing = [
        name
        for name in catalog.sections()
        if name not in catalog.SECTION_WRITE_CODES
    ]
    assert missing == []


def test_every_dashboard_spec_reads_the_field_that_its_key_names() -> None:
    """验证大屏参数项读取器对应配置对象上的同名字段。"""
    settings = build_settings()
    mismatched = [
        spec.key
        for name in catalog.DASHBOARD_SCOPE
        for spec in catalog.specs_of(name) or ()
        if spec.read(settings) != getattr(settings, spec.key)
    ]
    assert mismatched == []


def test_every_collect_spec_names_the_collector_env_var() -> None:
    """验证采集参数项显式声明 COLLECT_ 前缀的环境变量名。"""
    unnamed = [
        spec.key
        for name in catalog.COLLECT_SCOPE
        for spec in catalog.specs_of(name) or ()
        if spec.env_override is None
        or not spec.env_override.startswith("COLLECT_")
    ]
    assert unnamed == []


def test_every_default_sits_inside_the_declared_range() -> None:
    """验证所有参数默认值均落在声明的上下界之内。"""
    settings = build_settings()
    outside = [
        spec.key
        for spec in _all_specs()
        if not spec.minimum <= spec.read(settings) <= spec.maximum
    ]
    assert outside == []


def test_every_spec_declares_a_usable_range() -> None:
    """验证所有参数项声明的下界严格小于上界。"""
    inverted = [
        spec.key for spec in _all_specs() if spec.minimum >= spec.maximum
    ]
    assert inverted == []


def test_every_spec_names_the_section_that_holds_it() -> None:
    """验证每个参数项的 section 字段与其所属分组一致。"""
    stray = [
        spec.key
        for name in catalog.sections()
        for spec in catalog.specs_of(name) or ()
        if spec.section != name
    ]
    assert stray == []


def test_the_env_name_carries_the_service_prefix() -> None:
    """验证平台参数环境变量名携带 PLATFORM_ 前缀。"""
    spec = catalog.spec_of(catalog.SECTION_DASHBOARD, "publish_window_ms")
    assert spec is not None
    assert catalog.env_name_of(spec) == "PLATFORM_PUBLISH_WINDOW_MS"


def test_a_secret_field_is_not_in_the_catalog() -> None:
    """验证密钥字段不会暴露在运行参数目录中。"""
    found = catalog.spec_of(catalog.SECTION_DASHBOARD, "edge_signing_secret")
    assert found is None


def test_an_unregistered_section_has_no_specs() -> None:
    """验证未登记分组查询返回 None。"""
    assert catalog.specs_of("opcua") is None


def _all_specs() -> list[catalog.ParamSpec]:
    """目录里的全部登记项。"""
    return [
        spec
        for name in catalog.sections()
        for spec in catalog.specs_of(name) or ()
    ]


def test_the_frame_size_ceiling_is_refused_at_startup() -> None:
    """验证单帧上限超过允许阈值时配置校验失败。"""
    with pytest.raises(ValidationError):
        build_settings(publish_max_items=PUBLISH_MAX_ITEMS_CEILING + 1)


def test_a_frame_size_at_the_ceiling_still_starts() -> None:
    """验证单帧上限等于允许阈值时配置校验通过。"""
    settings = build_settings(publish_max_items=PUBLISH_MAX_ITEMS_CEILING)
    assert settings.publish_max_items == PUBLISH_MAX_ITEMS_CEILING


def test_the_frame_size_ceiling_matches_the_catalog_bound() -> None:
    """验证目录声明的单帧上限与配置常量一致。"""
    spec = catalog.spec_of(catalog.SECTION_DASHBOARD, "publish_max_items")
    assert spec is not None
    assert spec.maximum == PUBLISH_MAX_ITEMS_CEILING


def test_the_plan_refresh_knob_takes_effect_without_a_restart() -> None:
    """验证计划刷新间隔参数标注为即时生效。"""
    spec = catalog.spec_of(catalog.SECTION_COLLECT, "plan_refresh_interval_s")
    assert spec is not None
    assert spec.tier == catalog.TIER_INSTANT


def test_collect_defaults_follow_the_deployment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证采集与归档参数默认值读取部署环境变量。

    Args: monkeypatch。
    """
    monkeypatch.setenv("COLLECT_SNAPSHOT_TTL_S", "94")
    monkeypatch.setenv("COLLECT_ARCHIVE_ENABLED", "false")
    settings = build_settings()
    ttl = catalog.spec_of("collect", "snapshot_ttl_s")
    archive = catalog.spec_of("archive", "enabled")
    assert ttl
    assert ttl.read(settings) == 94
    assert archive
    assert archive.read(settings) is False


@pytest.mark.parametrize(
    ("section", "key", "code"),
    [
        ("report", "report_schedule_enabled", "report:schedule"),
        ("modeling", "modeling_run_keep_per_pipeline", "modeling:manage"),
        ("hvac", "acstartup_max_rows", "ac:manage"),
        ("live", "collect_live_max_points", "collect:manage"),
    ],
)
def test_module_defaults_and_permissions(
    section: str, key: str, code: str
) -> None:
    """验证各业务模块参数默认值读取与写权限码绑定。

    Args: section, key, code。
    """
    spec = catalog.spec_of(section, key)
    assert spec
    assert spec.read(build_settings()) == getattr(build_settings(), key)
    assert catalog.SECTION_WRITE_CODES[section] == code


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("acpublish_interval_s", 180.0),
        ("acdaily_scheduler_interval_s", 180.0),
    ],
)
def test_hvac_intervals_cannot_reach_or_exceed_lease_ttl(
    key: str, value: float
) -> None:
    """验证暖通周期参数达到或超过租约有效期时被拒绝。

    Args: key, value。
    """
    settings = build_settings()
    with pytest.raises(ValidationFailed) as error:
        param_service._apply(settings, {key: value})
    assert error.value.details[0].field == f"values.{key}"


def test_apply_reuses_startup_collector_defaults_without_reading_env(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证参数应用复用启动期采集默认值而不重复读取环境。

    Args: monkeypatch。
    """
    settings = build_settings()

    def forbid_reread(*_args: object, **_kwargs: object) -> object:
        """在被误调用时立即失败的守卫替身。

        Args: _args, _kwargs。
        """
        raise AssertionError("禁止在请求期重新读取 CollectorDefaults")

    monkeypatch.setattr(
        platform_settings.CollectorDefaults, "__init__", forbid_reread
    )
    applied = param_service._apply(settings, {"acpublish_interval_s": 120.0})
    assert applied.acpublish_interval_s == 120.0
    assert applied.collector_defaults is settings.collector_defaults

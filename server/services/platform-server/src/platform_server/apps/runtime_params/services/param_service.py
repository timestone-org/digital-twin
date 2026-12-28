"""运行参数的查询、更新、重置与有效值计算服务。"""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import acquire_tx_lock
from lib.errors import FieldError, ValidationFailed
from lib.logging import get_logger
from platform_server.apps.runtime_params.catalog import (
    COLLECT_SCOPE,
    INT_KIND,
    MODULE_ROUTES,
    SECTION_WRITE_CODES,
    SWITCH_KIND,
    ParamSpec,
    ParamValue,
    env_name_of,
    spec_of,
    specs_of,
)
from platform_server.apps.runtime_params.crud import (
    OverrideWrite,
    override_crud,
)
from platform_server.apps.runtime_params.errors import RuntimeParamUnknown
from platform_server.apps.runtime_params.models import RuntimeParamOverride
from platform_server.apps.runtime_params.schemas import (
    RuntimeParamOut,
    RuntimeParamWriteIn,
)
from platform_server.settings import DB_SCHEMA, Settings

_logger = get_logger("platform.runtime_params")

# 存在跨字段或预算约束的运行参数分组集合
_CROSS_FIELD_SECTIONS: frozenset[str] = frozenset({"modeling", "hvac"})


@dataclass(frozen=True)
class Effective:
    """单项运行参数此刻的有效值及其变更元信息。"""

    value: ParamValue
    previous: ParamValue | None
    updated_at: datetime | None
    updated_by: str | None
    updated_by_name: str | None = None


async def read_items(
    session: AsyncSession,
    *,
    settings: Settings,
    section: str | None,
    scope: tuple[str, ...],
) -> list[RuntimeParamOut]:
    """按指定范围查询运行参数列表，指定分组时仅返回该分组。

    Args: session, settings, section, scope。
    """
    if section is not None:
        specs = require_in_scope(section, scope)
        return await _section_items_for(
            session, settings=settings, section=section, specs=specs
        )
    grouped = [
        await section_items(session, settings=settings, section=name)
        for name in scope
    ]
    return [item for items in grouped for item in items]


def require_in_scope(
    section: str, scope: tuple[str, ...]
) -> tuple[ParamSpec, ...]:
    """校验参数分组位于允许范围内并返回其全部参数规格。

    Args: section, scope。
    """
    return _resolve_specs(section, scope)


def _resolve_specs(
    section: str, scope: tuple[str, ...] | None
) -> tuple[ParamSpec, ...]:
    """校验分组范围并返回该分组的全部参数规格。Args: section, scope。"""
    if scope is not None and section not in scope:
        raise RuntimeParamUnknown(f"没有名为「{section}」的运行参数分组")
    return require_specs(section)


async def _section_items_for(
    session: AsyncSession,
    *,
    settings: Settings,
    section: str,
    specs: tuple[ParamSpec, ...],
) -> list[RuntimeParamOut]:
    """按给定参数规格组装指定分组的运行参数条目。

    Args: session, settings, section, specs。
    """
    stored = await stored_rows(session, section)
    return [
        to_param_out(spec, settings=settings, row=stored.get(spec.key))
        for spec in specs
    ]


async def section_items(
    session: AsyncSession, *, settings: Settings, section: str
) -> list[RuntimeParamOut]:
    """按目录顺序返回指定分组的全部运行参数条目。

    Args: session, settings, section。
    """
    return await _section_items_for(
        session,
        settings=settings,
        section=section,
        specs=require_specs(section),
    )


async def write_section(
    session: AsyncSession,
    *,
    settings: Settings,
    section: str,
    payload: RuntimeParamWriteIn,
    caller: CallerContext,
    scope: tuple[str, ...] | None = None,
    on_committed: Callable[[], Awaitable[None]] | None = None,
) -> list[RuntimeParamOut]:
    """更新指定分组内的参数值，未指定的参数保持不变。

    Args: session, settings, section, payload, caller, scope, on_committed。
    """
    specs = _resolve_specs(section, scope)
    spec_by_key = {spec.key: spec for spec in specs}
    cleaned = _validate_patch(spec_by_key, payload.values)
    if section in MODULE_ROUTES:
        await _lock_group(session, section)
    stored = await stored_rows(session, section)
    if section in _CROSS_FIELD_SECTIONS:
        merged = {
            spec.key: effective_of(
                spec, settings=settings, row=stored.get(spec.key)
            ).value
            for spec in specs
        }
        merged.update(cleaned)
        _apply(settings, merged)
    await _persist_writes(
        session,
        settings=settings,
        section=section,
        spec_by_key=spec_by_key,
        cleaned=cleaned,
        stored=stored,
        caller=caller,
    )
    await session.flush()
    state = [
        to_param_out(spec, settings=settings, row=stored.get(spec.key))
        for spec in specs
    ]
    _logger.info(
        "runtime_params_updated",
        "运行参数已更新",
        section=section,
        keys=sorted(cleaned),
    )
    if on_committed is not None:
        await session.commit()
        await on_committed()
    return state


def _validate_patch(
    spec_by_key: Mapping[str, ParamSpec],
    values: Mapping[str, ParamValue],
) -> dict[str, ParamValue]:
    """校验本次提交的参数键与取值，返回通过校验的键值映射。

    Args: spec_by_key, values。
    """
    cleaned: dict[str, ParamValue] = {}
    for key, given in values.items():
        spec = spec_by_key.get(key)
        if spec is None:
            raise RuntimeParamUnknown(f"运行参数目录里没有「{key}」这一项")
        cleaned[key] = validated(spec, given)
    return cleaned


def _override_row(write: OverrideWrite) -> RuntimeParamOverride:
    """按覆盖写入快照构造对应的内存覆盖行对象。Args: write。"""
    name_at = write.updated_at if write.actor_name is not None else None
    return RuntimeParamOverride(
        section=write.section,
        key=write.key,
        value_json=write.value,
        previous_value_json=write.previous,
        updated_by=write.actor,
        updated_by_name=write.actor_name,
        updated_by_name_at=name_at,
        updated_at=write.updated_at,
    )


async def _persist_writes(
    session: AsyncSession,
    *,
    settings: Settings,
    section: str,
    spec_by_key: Mapping[str, ParamSpec],
    cleaned: Mapping[str, ParamValue],
    stored: dict[str, RuntimeParamOverride],
    caller: CallerContext,
) -> None:
    """将已校验的参数变更写入或清除覆盖表，并同步更新内存映射。

    Args: session, settings, section, spec_by_key, cleaned, stored, caller。
    """
    actor = str(caller.user_id)
    actor_name = _account_name(caller, actor)
    updated_at: datetime | None = None
    for key, value in cleaned.items():
        spec = spec_by_key[key]
        if value == spec.read(settings):
            await override_crud.remove(session, section=section, key=key)
            stored.pop(key, None)
            continue
        if updated_at is None:
            updated_at = await override_crud.write_time(session)
        current = effective_of(spec, settings=settings, row=stored.get(key))
        write = OverrideWrite(
            section=section,
            key=key,
            value=value,
            previous=current.value,
            actor=actor,
            actor_name=actor_name,
            updated_at=updated_at,
        )
        await override_crud.upsert(session, write)
        stored[key] = _override_row(write)


def _account_name(caller: CallerContext, actor: str) -> str | None:
    """提取可用于记录的操作者显示名，无可用名称时返回空。

    Args: caller, actor。
    """
    if caller.username in ("", actor):
        return None
    return caller.username


async def reset_section(
    session: AsyncSession,
    *,
    settings: Settings,
    section: str,
    actor: str,
    scope: tuple[str, ...] | None = None,
    on_committed: Callable[[], Awaitable[None]] | None = None,
) -> list[RuntimeParamOut]:
    """清除指定分组的覆盖值，使其恢复为默认配置。

    Args: session, settings, section, actor, scope, on_committed。
    """
    specs = _resolve_specs(section, scope)
    if section in MODULE_ROUTES:
        await _lock_group(session, section)
    removed = await override_crud.remove_section(session, section)
    await session.flush()
    state = [to_param_out(spec, settings=settings, row=None) for spec in specs]
    _logger.info(
        "runtime_params_reset",
        "运行参数已恢复默认",
        section=section,
        removed=removed,
        actor=actor,
    )
    if on_committed is not None:
        await session.commit()
        await on_committed()
    return state


async def effective_values(
    session: AsyncSession, *, settings: Settings, section: str
) -> dict[str, ParamValue]:
    """返回指定分组内所有参数的当前有效值映射。

    Args: session, settings, section。
    """
    specs = require_specs(section)
    stored = await stored_rows(session, section)
    return {
        spec.key: effective_of(
            spec, settings=settings, row=stored.get(spec.key)
        ).value
        for spec in specs
    }


async def overrides_for_plan(
    session: AsyncSession,
) -> dict[str, dict[str, ParamValue]]:
    """返回采集与归档分组中当前已覆盖且有效的参数值映射。

    Args: session。
    """
    out: dict[str, dict[str, ParamValue]] = {}
    for section in COLLECT_SCOPE:
        stored = await stored_rows(session, section)
        values = {
            key: value
            for key, row in stored.items()
            if (spec := spec_of(section, key)) is not None
            and (value := stored_value(spec, row.value_json)) is not None
        }
        if values:
            out[section] = values
    return out


async def stored_rows(
    session: AsyncSession, section: str
) -> dict[str, RuntimeParamOverride]:
    """查询指定分组的覆盖记录并按参数键索引。

    Args: session, section。
    """
    rows = await override_crud.list_section(session, section)
    return {row.key: row for row in rows}


def to_param_out(
    spec: ParamSpec, *, settings: Settings, row: RuntimeParamOverride | None
) -> RuntimeParamOut:
    """将参数规格与覆盖状态组装为对外返回对象。

    Args: spec, settings, row。
    """
    current = effective_of(spec, settings=settings, row=row)
    return RuntimeParamOut(
        section=spec.section,
        key=spec.key,
        env_name=env_name_of(spec),
        write_code=SECTION_WRITE_CODES[spec.section],
        label=spec.label,
        hint=spec.hint,
        kind=spec.kind,
        unit=spec.unit,
        step=spec.step,
        minimum=spec.minimum,
        maximum=spec.maximum,
        tier=spec.tier,
        danger=spec.danger,
        value=current.value,
        default_value=spec.read(settings),
        previous_value=current.previous,
        is_overridden=current.updated_at is not None,
        updated_at=current.updated_at,
        updated_by=current.updated_by,
        updated_by_name=current.updated_by_name,
    )


def effective_of(
    spec: ParamSpec, *, settings: Settings, row: RuntimeParamOverride | None
) -> Effective:
    """计算单项参数的当前有效值及覆盖元信息。

    Args: spec, settings, row。
    """
    default = spec.read(settings)
    stored = None if row is None else stored_value(spec, row.value_json)
    if row is None or stored is None:
        if row is not None:
            _logger.warning(
                "runtime_param_override_unreadable",
                "覆盖值的形状与登记类型不符，本项按未覆盖处理",
                section=spec.section,
                key=spec.key,
            )
        return _untouched(default)
    return Effective(
        value=stored,
        previous=stored_value(spec, row.previous_value_json),
        updated_at=row.updated_at,
        updated_by=row.updated_by or None,
        updated_by_name=_stored_account_name(row),
    )


def stored_value(spec: ParamSpec, raw: Any) -> ParamValue | None:
    """按参数类型校验并收敛持久化覆盖值，类型不匹配时返回空。

    Args: spec, raw。
    """
    if spec.kind == SWITCH_KIND:
        return raw if isinstance(raw, bool) else None
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    return raw


def require_specs(section: str) -> tuple[ParamSpec, ...]:
    """获取指定分组的全部参数规格，分组不存在时抛出异常。

    Args: section。
    """
    specs = specs_of(section)
    if specs is None:
        raise RuntimeParamUnknown(f"没有名为「{section}」的运行参数分组")
    return specs


def require_spec(section: str, key: str) -> ParamSpec:
    """获取指定参数的规格，参数未登记时抛出异常。

    Args: section, key。
    """
    spec = spec_of(section, key)
    if spec is None:
        raise RuntimeParamUnknown(f"运行参数目录里没有「{key}」这一项")
    return spec


def _stored_account_name(row: RuntimeParamOverride) -> str | None:
    """返回与当前更新时间匹配的操作者名称，不匹配时返回空。Args: row。"""
    if row.updated_by_name_at != row.updated_at:
        return None
    return row.updated_by_name


def validated(spec: ParamSpec, value: ParamValue) -> ParamValue:
    """按参数类型与取值范围校验输入值，越界或类型不符时抛出异常。

    Args: spec, value。
    """
    if spec.kind == SWITCH_KIND:
        if not isinstance(value, bool):
            raise _rejected(
                spec, "runtime_param_not_a_switch", "这一项只接受开或关"
            )
        return value
    if isinstance(value, bool):
        raise _rejected(spec, "runtime_param_not_a_number", "这一项要的是数字")
    if spec.kind == INT_KIND and not isinstance(value, int):
        raise _rejected(
            spec, "runtime_param_not_an_integer", "这一项只接受整数"
        )
    if not spec.minimum <= value <= spec.maximum:
        raise _rejected(
            spec,
            "runtime_param_out_of_range",
            f"取值要在 {spec.minimum} 到 {spec.maximum} 之间",
        )
    return value


def _untouched(default: ParamValue) -> Effective:
    """构造未覆盖参数的有效值对象。

    Args: default。
    """
    return Effective(
        value=default, previous=None, updated_at=None, updated_by=None
    )


def _rejected(spec: ParamSpec, code: str, message: str) -> ValidationFailed:
    """构造指向指定参数字段的校验失败异常。

    Args: spec, code, message。
    """
    return ValidationFailed(
        f"{spec.label}：{message}",
        details=(
            FieldError(field=f"values.{spec.key}", code=code, message=message),
        ),
    )


async def _lock_group(session: AsyncSession, section: str) -> None:
    """对指定参数分组加事务级互斥保护以串行化变更校验。

    Args: session, section。
    """
    await acquire_tx_lock(
        session,
        f"platform:runtime-params:{section}",
        schema=DB_SCHEMA,
    )


def _apply(settings: Settings, values: dict[str, ParamValue]) -> Settings:
    """应用候选参数值并校验组合约束与预算规则。Args: settings, values。"""
    base = settings.model_dump(by_alias=True)
    try:
        candidate = Settings(
            _env_file=None,
            _collector_defaults=settings.collector_defaults,
            **{**base, **values},
        )
    except ValidationError as error:
        first = error.errors()[0] if error.errors() else None
        field = str(first["loc"][0]) if first and first.get("loc") else "values"
        message = "请核对预测发布周期、单模型时限及建模取数预算。"
        raise ValidationFailed(
            message,
            details=(
                FieldError(
                    field=f"values.{field}",
                    code="runtime_param_combination_invalid",
                    message=message,
                ),
            ),
        ) from None
    _validate_budgets(candidate, values)
    return candidate


def _budget_rules(candidate: Settings) -> tuple[tuple[str, bool, str], ...]:
    """返回候选配置下各项时限与周期的预算校验规则。Args: candidate。"""
    return (
        (
            "modeling_stale_minutes",
            candidate.modeling_stale_minutes * 60000
            <= candidate.modeling_claim_idle_ms,
            "中断判定时间须长于队列认领时间",
        ),
        (
            "modeling_node_timeout_s",
            candidate.modeling_node_timeout_s * 1000
            >= candidate.modeling_claim_idle_ms,
            "节点时限须短于队列认领时间",
        ),
        (
            "acmodel_train_timeout_s",
            candidate.acmodel_train_timeout_s * 1000
            >= candidate.acmodel_claim_idle_ms,
            "训练时限须短于队列认领时间",
        ),
        (
            "acstartup_shard_timeout_s",
            candidate.acstartup_shard_timeout_s * 1000
            >= candidate.acstartup_claim_idle_ms,
            "分片时限须短于队列认领时间",
        ),
        (
            "acdaily_timeout_s",
            candidate.acdaily_timeout_s * 1000
            >= candidate.acdaily_claim_idle_ms,
            "日提取时限须短于队列认领时间",
        ),
        (
            "acdaily_scheduler_interval_s",
            candidate.acdaily_scheduler_interval_s
            >= candidate.acdaily_lease_ttl_s,
            "每日提取检查周期须短于租约周期",
        ),
        (
            "acpublish_interval_s",
            candidate.acpublish_interval_s >= candidate.acpublish_lease_ttl_s,
            "预测发布周期须短于租约周期",
        ),
        (
            "acpublish_budget_s",
            candidate.acpublish_budget_s >= candidate.acpublish_lease_ttl_s,
            "发布时限须短于租约周期",
        ),
    )


def _validate_budgets(
    candidate: Settings, values: dict[str, ParamValue]
) -> None:
    """校验本次变更涉及的参数是否满足各项时限与周期约束。

    Args: candidate, values。
    """
    for key, invalid, message in _budget_rules(candidate):
        if key in values and invalid:
            raise ValidationFailed(
                message,
                details=(
                    FieldError(
                        field=f"values.{key}",
                        code="runtime_param_budget_invalid",
                        message=message,
                    ),
                ),
            )


async def startup_settings(
    session: AsyncSession, settings: Settings, sections: tuple[str, ...]
) -> Settings:
    """在启动阶段合并指定分组中需重启生效的参数覆盖值。

    Args: session, settings, sections。
    """
    values: dict[str, ParamValue] = {}
    for name in sections:
        for key, row in (await stored_rows(session, name)).items():
            if (
                spec := spec_of(name, key)
            ) is not None and spec.tier == "restart":
                values[key] = validated(spec, row.value_json)
    return _apply(settings, values) if values else settings


async def report_enabled(session: AsyncSession, is_enabled: bool) -> bool:
    """读取报告调度开关的有效值，未覆盖时返回传入的默认值。

    Args: session, is_enabled。
    """
    row = (await stored_rows(session, "report")).get("report_schedule_enabled")
    if row is None or not isinstance(row.value_json, bool):
        return is_enabled
    return row.value_json

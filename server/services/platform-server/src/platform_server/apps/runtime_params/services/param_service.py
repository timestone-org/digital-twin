"""运行参数的读写。事务边界在这一层：crud 不提交，api 不写业务。

读 = 环境变量给的默认值叠加覆盖行；`:reset` = 删掉该分组的覆盖行。

⚠ 环境变量是永久默认值而不是一次性播种：这里没有任何一步会把配置对象上的
取值抄进表里，表里也不会出现一行与默认值相等的覆盖——「改回默认」删掉那一行
而不是存一个等值，否则这一项从此不再跟随环境变量，界面上却看不出任何区别。
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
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
from platform_server.settings import Settings

_logger = get_logger("platform.runtime_params")


@dataclass(frozen=True)
class Effective:
    """一项此刻的有效值与它的来历。没有覆盖行时后三个字段都是 None。"""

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
    """列出运行参数。给了 `section` 就只回那一组，给了不认识的名字即 400。

    ⚠ `scope` 是这条路由服务的分组集合：分组按写权限码拆在两条路由上
    （/runtime-params 与 /collect-runtime-params），越界的分组名按不存在处理，
    否则拿大屏读码就能看采集参数。
    Args: session, settings, section, scope。
    """
    if section is None:
        names = scope
    else:
        require_in_scope(section, scope)
        names = (section,)
    grouped = [
        await section_items(session, settings=settings, section=name)
        for name in names
    ]
    return [item for items in grouped for item in items]


def require_in_scope(section: str, scope: tuple[str, ...]) -> None:
    """分组必须在这条路由的服务范围内，否则按不存在处理。

    Args: section, scope。
    """
    if section not in scope:
        raise RuntimeParamUnknown(f"没有名为「{section}」的运行参数分组")
    require_specs(section)


async def section_items(
    session: AsyncSession, *, settings: Settings, section: str
) -> list[RuntimeParamOut]:
    """一个分组此刻的全部条目，顺序即目录顺序。

    Args: session, settings, section。
    """
    specs = require_specs(section)
    stored = await stored_rows(session, section)
    return [
        to_param_out(spec, settings=settings, row=stored.get(spec.key))
        for spec in specs
    ]


async def write_section(
    session: AsyncSession,
    *,
    settings: Settings,
    section: str,
    payload: RuntimeParamWriteIn,
    caller: CallerContext,
) -> list[RuntimeParamOut]:
    """改一个分组里的若干项。没给的项不动。

    Args: session, settings, section, payload, caller。
    """
    require_specs(section)
    await _check_patch(session, settings, section, payload)
    actor = str(caller.user_id)
    actor_name = _account_name(caller, actor)
    updated_at = await override_crud.write_time(session)
    stored = await stored_rows(session, section)
    for key, given in payload.values.items():
        spec = require_spec(section, key)
        value = validated(spec, given)
        if value == spec.read(settings):
            await override_crud.remove(session, section=section, key=key)
            continue
        current = effective_of(spec, settings=settings, row=stored.get(key))
        await override_crud.upsert(
            session,
            OverrideWrite(
                section=section,
                key=key,
                value=value,
                previous=current.value,
                actor=actor,
                actor_name=actor_name,
                updated_at=updated_at,
            ),
        )
    await session.flush()
    _logger.info(
        "runtime_params_updated",
        "运行参数已更新",
        section=section,
        keys=sorted(payload.values),
    )
    return await section_items(session, settings=settings, section=section)


def _account_name(caller: CallerContext, actor: str) -> str | None:
    """旧签名只提供已验证的 UUID。"""
    if caller.is_service or caller.username in ("", actor):
        return None
    return caller.username


async def reset_section(
    session: AsyncSession, *, settings: Settings, section: str, actor: str
) -> list[RuntimeParamOut]:
    """删掉该分组的全部覆盖行，此后重新跟随环境变量。

    Args: session, settings, section, actor。
    """
    require_specs(section)
    if section in MODULE_ROUTES:
        await _lock_group(session, section)
    removed = len(await stored_rows(session, section))
    await override_crud.remove_section(session, section)
    await session.flush()
    _logger.info(
        "runtime_params_reset",
        "运行参数已恢复默认",
        section=section,
        removed=removed,
        actor=actor,
    )
    return await section_items(session, settings=settings, section=section)


async def effective_values(
    session: AsyncSession, *, settings: Settings, section: str
) -> dict[str, ParamValue]:
    """一个分组此刻的**全部有效值** `{键: 值}`，给本进程内的消费者用。

    ⚠ 与 `overrides_for_plan` 相反：那一份只回稀疏的覆盖值（消费者在别的进程，
    自己有一套环境变量兜底），这一份把回落也做完——同进程的消费者拿到的必须是
    「此刻真正生效的那个数」，让它自己再兜一遍就是两份口径。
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
    """采集/归档分组当前的覆盖值（稀疏），给采集计划下发用。

    ⚠ 只回**覆盖值**不回默认值：没覆盖的键由 collector 自己的环境变量兜底。
    形状与登记类型不符的行按未覆盖处理（与读面同一条口径）。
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
    """一个分组的覆盖行，按键索引。

    Args: session, section。
    """
    rows = await override_crud.list_section(session, section)
    return {row.key: row for row in rows}


def to_param_out(
    spec: ParamSpec, *, settings: Settings, row: RuntimeParamOverride | None
) -> RuntimeParamOut:
    """一项的对外形态：登记信息 + 有效值 + 默认值。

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
    """一项此刻的有效值：有覆盖行就用它，否则回落到环境变量。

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
    """把 JSONB 里的覆盖值按登记类型收敛；形状不对给 None。

    ⚠ `Any` 只在这一处：JSONB 出来就是无类型的。布尔要按类型分流——它在
    Python 里是 int 的子类，不挡就会让一个 `true` 悄悄变成 1，或反过来。
    Args: spec, raw。
    """
    if spec.kind == SWITCH_KIND:
        return raw if isinstance(raw, bool) else None
    if isinstance(raw, bool) or not isinstance(raw, int | float):
        return None
    return raw


def require_specs(section: str) -> tuple[ParamSpec, ...]:
    """一个分组的全部登记项，没这个分组即 400。

    Args: section。
    """
    specs = specs_of(section)
    if specs is None:
        raise RuntimeParamUnknown(f"没有名为「{section}」的运行参数分组")
    return specs


def require_spec(section: str, key: str) -> ParamSpec:
    """一项的登记信息，没登记即 400。

    Args: section, key。
    """
    spec = spec_of(section, key)
    if spec is None:
        raise RuntimeParamUnknown(f"运行参数目录里没有「{key}」这一项")
    return spec


def _stored_account_name(row: RuntimeParamOverride) -> str | None:
    """旧写入者只更新 updated_at，不能沿用上次写入的名字。"""
    if row.updated_by_name_at != row.updated_at:
        return None
    return row.updated_by_name


def validated(spec: ParamSpec, value: ParamValue) -> ParamValue:
    """过登记的类型与范围闸。越界一律拒绝，**不静默夹到边界**。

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
    """没有覆盖行时的有效值。

    Args: default。
    """
    return Effective(
        value=default, previous=None, updated_at=None, updated_by=None
    )


def _rejected(spec: ParamSpec, code: str, message: str) -> ValidationFailed:
    """造一条指到具体字段上的校验失败（`ValidationFailed` → 400）。

    Args: spec, code, message。
    """
    return ValidationFailed(
        f"{spec.label}：{message}",
        details=(
            FieldError(field=f"values.{spec.key}", code=code, message=message),
        ),
    )


async def _check_patch(
    session: AsyncSession,
    settings: Settings,
    section: str,
    payload: RuntimeParamWriteIn,
) -> None:
    if section in MODULE_ROUTES:
        await _lock_group(session, section)
        current_values = await effective_values(
            session, settings=settings, section=section
        )
        for key, given in payload.values.items():
            current_values[key] = validated(require_spec(section, key), given)
        _apply(settings, current_values)


async def _lock_group(session: AsyncSession, section: str) -> None:
    """串行校验同组关联参数，包括尚未创建覆盖行的首次写入。"""
    await session.execute(
        text("SELECT pg_advisory_xact_lock(38191, hashtext(:section))"),
        {"section": section},
    )


def _apply(settings: Settings, values: dict[str, ParamValue]) -> Settings:
    """交叉检查任务时限、队列认领与租约周期。Args: settings, values。"""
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
    """后台进程装配前合并白名单内的覆盖。Args: session, settings, sections。"""
    values: dict[str, ParamValue] = {}
    for name in sections:
        for key, row in (await stored_rows(session, name)).items():
            if (
                spec := spec_of(name, key)
            ) is not None and spec.tier == "restart":
                values[key] = validated(spec, row.value_json)
    return _apply(settings, values) if values else settings


async def report_enabled(session: AsyncSession, is_enabled: bool) -> bool:
    """读取调度开关，未覆盖时使用本进程的环境默认值。"""
    row = (await stored_rows(session, "report")).get("report_schedule_enabled")
    if row is None or not isinstance(row.value_json, bool):
        return is_enabled
    return row.value_json

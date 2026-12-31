"""提供空调季节达标范围配置的读取、保存与回显能力。"""

import uuid
from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from platform_server.apps.hvac.errors import AcUnitNotFound
from platform_server.apps.hvac.models import AcMetricLimit, AcUnit
from platform_server.apps.hvac.rooms import RoomUnit
from platform_server.apps.hvac.schemas.ac_compliance import (
    CompliancePolicyIn,
    CompliancePolicyOut,
    EffectiveComplianceOut,
    WinterPeriodIn,
)
from platform_server.apps.hvac.schemas.ac_configuration import (
    StoredWinterPolicy,
)
from platform_server.apps.hvac.schemas.ac_data import (
    MetricLimitIn,
    MetricLimitOut,
)
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.services import ac_data_service
from platform_server.apps.hvac.services.ac_configuration_guard import lock_unit

_logger = get_logger("platform.hvac.compliance")


async def read_policy(
    session: AsyncSession, unit_id: uuid.UUID, *, timezone: str
) -> CompliancePolicyOut:
    """读取空调达标范围配置及当前生效季节。Args: session, unit_id, timezone。"""
    unit, non_winter = await _stored_policy(session, unit_id)
    winter = (
        None
        if unit.winter_policy is None
        else StoredWinterPolicy.model_validate(unit.winter_policy)
    )
    return _build_policy_out(
        winter_period=None if winter is None else winter.period,
        non_winter=non_winter,
        winter_limits=() if winter is None else winter.limits,
        timezone=timezone,
    )


async def put_policy(
    session: AsyncSession,
    unit_id: uuid.UUID,
    payload: CompliancePolicyIn,
    *,
    timezone: str,
) -> CompliancePolicyOut:
    """保存空调季节周期与两季达标范围配置。

    Args: session, unit_id, payload, timezone。
    """
    unit = await lock_unit(session, unit_id)
    non_winter = await ac_data_service.replace_metric_limits_locked(
        session,
        ac_unit_id=unit_id,
        items=payload.non_winter,
    )
    unit.winter_policy = (
        None
        if payload.winter_period is None
        else StoredWinterPolicy(
            period=payload.winter_period,
            limits=payload.winter,
        ).model_dump(mode="json")
    )
    await session.flush()
    _logger.info(
        "ac_compliance_policy_set",
        "季节达标范围已保存",
        ac_unit_id=str(unit_id),
    )
    return _build_policy_out(
        winter_period=payload.winter_period,
        non_winter=non_winter.items,
        winter_limits=payload.winter,
        timezone=timezone,
    )


def _build_policy_out(
    *,
    winter_period: WinterPeriodIn | None,
    non_winter: list[MetricLimitOut],
    winter_limits: Sequence[MetricLimitIn],
    timezone: str,
) -> CompliancePolicyOut:
    """根据两季达标范围与当前时刻构造季节配置响应。

    Args: winter_period, non_winter, winter_limits, timezone。
    """
    at = utcnow()
    period = (
        None
        if winter_period is None
        else WinterPeriod(winter_period.start, winter_period.end)
    )
    return CompliancePolicyOut(
        winter_period=winter_period,
        non_winter=non_winter,
        winter=(
            []
            if winter_period is None
            else [
                MetricLimitOut(
                    metric=item.metric,
                    lower_limit=_bound(item.lower_limit),
                    upper_limit=_bound(item.upper_limit),
                )
                for item in winter_limits
            ]
        ),
        effective_season=(
            "winter"
            if period is not None and period.contains(at, timezone)
            else "non_winter"
        ),
        effective_at=at,
        timezone=timezone,
    )


def _bound(value: Decimal | None) -> Decimal | None:
    """将达标边界值量化为两位小数。Args: value。"""
    if value is None:
        return None
    quantized = value.quantize(Decimal("0.01"))
    return Decimal("0.00") if quantized == 0 else quantized


def effective_compliance(
    units: Sequence[RoomUnit], at: datetime, timezone: str
) -> list[EffectiveComplianceOut]:
    """生成各机组在指定时刻生效的季节与达标范围列表。

    Args: units, at, timezone。
    """
    return [
        EffectiveComplianceOut(
            serial=unit.serial,
            season=unit.season_at(at, timezone),
            limits=[
                MetricLimitOut(
                    metric=metric,
                    lower_limit=band.lower,
                    upper_limit=band.upper,
                )
                for metric, band in sorted(unit.at(at, timezone).bands.items())
            ],
        )
        for unit in units
    ]


async def _stored_policy(
    session: AsyncSession, unit_id: uuid.UUID
) -> tuple[AcUnit, list[MetricLimitOut]]:
    """读取空调实体及已保存的非冬季达标范围。Args: session, unit_id。"""
    rows = (
        await session.execute(
            select(AcUnit, AcMetricLimit)
            .outerjoin(AcMetricLimit, AcMetricLimit.ac_unit_id == AcUnit.id)
            .where(AcUnit.id == unit_id)
            .order_by(AcMetricLimit.metric)
            .execution_options(populate_existing=True)
        )
    ).all()
    if not rows:
        raise AcUnitNotFound("空调不存在")
    return rows[0][0], [
        MetricLimitOut(
            metric=limit.metric,
            lower_limit=limit.lower_limit,
            upper_limit=limit.upper_limit,
        )
        for _, limit in rows
        if limit is not None
    ]

"""批量读取房间配置、封存快照与校验指纹，供抽取和模型共用。"""

import hashlib
import json
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, field
from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import TypeAdapter
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.crud import room_crud
from platform_server.apps.hvac.datasets import DATASET_RAW_MINUTE
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcModel,
    AcStartupBatch,
    AcUnit,
)
from platform_server.apps.hvac.rooms import MetricBand, RoomUnit
from platform_server.apps.hvac.schemas.ac_compliance import WinterPeriodIn
from platform_server.apps.hvac.schemas.ac_configuration import (
    BoundUnitSnapshot,
    RoomConfigurationSnapshot,
    StoredWinterPolicy,
)
from platform_server.apps.hvac.schemas.ac_data import MetricLimitIn
from platform_server.apps.hvac.seasons import WinterPeriod
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    ExtractionRules,
)
from platform_server.apps.hvac.startup_assessment import (
    ColdStartAssessment,
    cold_start_assessment,
)


@dataclass(frozen=True)
class BoundUnit:
    """一台空调及其数据源对象。"""

    unit: RoomUnit
    source_object: str


@dataclass(frozen=True)
class RoomConfiguration:
    """一个房间在抽取、训练和推理时共同校验的配置。"""

    units: tuple[BoundUnit, ...]
    members: tuple[str, ...]
    timezone: str
    rules_fingerprint: str
    rules: ExtractionRules
    # 实时台账定位键，不参与已冻结的计算配置。
    member_ids: Mapping[str, uuid.UUID] = field(
        default_factory=dict[str, uuid.UUID],
        compare=False,
        repr=False,
        kw_only=True,
    )

    def snapshot(self) -> dict[str, object]:
        """将当前房间配置序列化为快照字典。"""
        return RoomConfigurationSnapshot(
            units=[unit_snapshot(bound) for bound in self.units],
            members=list(self.members),
            timezone=self.timezone,
            rules_fingerprint=self.rules_fingerprint,
            rules=asdict(self.rules),
        ).model_dump(mode="json")

    def snapshot_and_fingerprint(self) -> tuple[dict[str, object], str]:
        """一次序列化产出当前房间配置快照及其稳定指纹。"""
        snap = self.snapshot()
        return snap, snapshot_fingerprint(snap)

    def fingerprint(self) -> str:
        """计算当前房间配置快照的稳定指纹。"""
        return self.snapshot_and_fingerprint()[1]


def snapshot_fingerprint(snapshot: Mapping[str, object]) -> str:
    """计算已序列化配置快照的稳定摘要指纹。Args: snapshot。"""
    encoded = json.dumps(snapshot, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest()


def _limits(bands: Mapping[str, MetricBand]) -> list[MetricLimitIn]:
    """将指标上下限映射转换为排序后的输入列表。Args: bands。"""
    return [
        MetricLimitIn(
            metric=metric,
            lower_limit=_decimal(band.lower),
            upper_limit=_decimal(band.upper),
        )
        for metric, band in sorted(bands.items())
    ]


def _decimal(value: Decimal | None) -> Decimal | None:
    """将数值量化为两位小数，空值保持不变。Args: value。"""
    return value.quantize(Decimal("0.01")) if value is not None else None


def unit_snapshot(bound: BoundUnit) -> BoundUnitSnapshot:
    """将已绑定机组配置转换为可持久化快照模型。Args: bound。"""
    unit = bound.unit
    period = unit.winter_period
    winter = (
        None
        if period is None
        else StoredWinterPolicy(
            period=WinterPeriodIn(start=period.start, end=period.end),
            limits=_limits(unit.winter_bands),
        )
    )
    return BoundUnitSnapshot(
        serial=unit.serial,
        source_object=bound.source_object,
        non_winter=_limits(unit.bands),
        winter=winter,
    )


def bands_of(items: Sequence[MetricLimitIn]) -> dict[str, MetricBand]:
    """把校验过的存储值收敛为进程内范围。

    Args: items。"""
    return {
        item.metric: MetricBand(item.lower_limit, item.upper_limit)
        for item in items
        if item.lower_limit is not None or item.upper_limit is not None
    }


def room_unit(
    serial: str,
    bands: Mapping[str, MetricBand],
    winter: StoredWinterPolicy | None,
) -> RoomUnit:
    """构造不可变的机组计算配置。

    Args: serial, bands, winter。"""
    return RoomUnit(
        serial=serial,
        bands=bands,
        winter_period=(
            None
            if winter is None
            else WinterPeriod(winter.period.start, winter.period.end)
        ),
        winter_bands={} if winter is None else bands_of(winter.limits),
    )


def restore_configuration(raw: dict[str, object]) -> RoomConfiguration:
    """校验并恢复持久化快照。

    Args: raw。"""
    stored = RoomConfigurationSnapshot.model_validate(raw)
    return RoomConfiguration(
        units=tuple(
            BoundUnit(
                room_unit(unit.serial, bands_of(unit.non_winter), unit.winter),
                unit.source_object,
            )
            for unit in stored.units
        ),
        members=tuple(stored.members),
        timezone=stored.timezone,
        rules_fingerprint=stored.rules_fingerprint,
        rules=TypeAdapter(ExtractionRules).validate_python(stored.rules),
    )


def read_batch_configuration(batch: AcStartupBatch) -> RoomConfiguration | None:
    """读取历史提示所用的快照。Args: batch。"""
    if batch.configuration_snapshot is None:
        return None
    try:
        restored = restore_configuration(batch.configuration_snapshot)
        ZoneInfo(restored.timezone)
    except (ValueError, ZoneInfoNotFoundError):
        return None
    return restored


def model_matches_configuration(
    model: AcModel, configuration: RoomConfiguration
) -> bool:
    """核对标签指纹或复用时冻结的推理配置。Args: model, configuration。"""
    snapshot = model.configuration_snapshot
    if snapshot is None:
        return False
    current = configuration.fingerprint()
    if model.precomputed_batch_id is None:
        return model.batch_fingerprint == current
    try:
        return restore_configuration(snapshot).fingerprint() == current
    except ValueError:
        return False


_LEGACY_UNASSESSED_VERSION = 3  # 支持旧事件投影的最低逻辑版本


def legacy_startup_assessment(
    batch: AcStartupBatch, configuration: RoomConfiguration | None
) -> ColdStartAssessment | None:
    """仅凭可核对的冷启动快照投影旧事件。Args: batch, configuration。"""
    if (
        configuration is None
        or not configuration.rules.is_cold_start_required
        or not configuration.units
        or not (
            _LEGACY_UNASSESSED_VERSION <= batch.logic_version <= LOGIC_VERSION
        )
        or configuration.fingerprint() != batch.params_fingerprint
    ):
        return None
    return cold_start_assessment(
        [bound.unit for bound in configuration.units], configuration.timezone
    )


async def _room_data(
    session: AsyncSession,
    room_ids: Sequence[uuid.UUID],
    *,
    should_lock_units: bool = False,
) -> tuple[
    dict[uuid.UUID, dict[str, uuid.UUID]], dict[uuid.UUID, list[BoundUnit]]
]:
    """单次查询读完整配置，避免两次查询夹入一次配置提交。

    Args: session, room_ids, should_lock_units。
    """
    if not room_ids:
        return {}, {}
    if should_lock_units:
        await room_crud.lock_configuration(
            session, frozenset(room_ids), should_share=True
        )
    rows = (
        await session.execute(
            select(AcUnit, AcDataBinding.source_object, AcMetricLimit)
            .outerjoin(
                AcDataBinding,
                and_(
                    AcDataBinding.ac_unit_id == AcUnit.id,
                    AcDataBinding.dataset == DATASET_RAW_MINUTE,
                ),
            )
            .outerjoin(AcMetricLimit, AcMetricLimit.ac_unit_id == AcUnit.id)
            .where(AcUnit.room_id.in_(room_ids))
            .order_by(AcUnit.room_id, AcUnit.serial, AcMetricLimit.metric)
            .execution_options(populate_existing=True)
        )
    ).all()
    units: dict[uuid.UUID, tuple[AcUnit, str | None]] = {}
    limits: dict[uuid.UUID, dict[str, MetricBand]] = {}
    for unit, source, limit in rows:
        units[unit.id] = (unit, source)
        if limit is not None:
            limits.setdefault(unit.id, {})[limit.metric] = MetricBand(
                limit.lower_limit, limit.upper_limit
            )
    return _group_units(units, limits)


def _group_units(
    units: Mapping[uuid.UUID, tuple[AcUnit, str | None]],
    limits: Mapping[uuid.UUID, Mapping[str, MetricBand]],
) -> tuple[
    dict[uuid.UUID, dict[str, uuid.UUID]], dict[uuid.UUID, list[BoundUnit]]
]:
    """按房间归并机组标识映射与已绑定计算配置。Args: units, limits。"""
    members: dict[uuid.UUID, dict[str, uuid.UUID]] = {}
    bound: dict[uuid.UUID, list[BoundUnit]] = {}
    for unit, source in units.values():
        members.setdefault(unit.room_id, {})[unit.serial] = unit.id
        if source is not None:
            winter = (
                None
                if unit.winter_policy is None
                else StoredWinterPolicy.model_validate(unit.winter_policy)
            )
            found = BoundUnit(
                room_unit(unit.serial, limits.get(unit.id, {}), winter), source
            )
            bound.setdefault(unit.room_id, []).append(found)
    return members, bound


async def load_bound_units(
    session: AsyncSession, room_id: uuid.UUID
) -> list[BoundUnit]:
    """批量读取已绑定机组的计算配置。

    Args: session, room_id。"""
    _, bound = await _room_data(session, [room_id])
    return bound.get(room_id, [])


async def load_configurations(
    session: AsyncSession,
    room_ids: Sequence[uuid.UUID],
    *,
    timezone: str,
    rules: ExtractionRules,
    should_lock_units: bool = False,
) -> dict[uuid.UUID, RoomConfiguration]:
    """批量构建指定房间集合的配置对象。

    Args: session, room_ids, timezone, rules, should_lock_units。
    """
    members, bound = await _room_data(
        session, room_ids, should_lock_units=should_lock_units
    )
    return {
        room_id: RoomConfiguration(
            tuple(bound.get(room_id, [])),
            tuple(members.get(room_id, {})),
            timezone,
            rules.fingerprint(),
            rules,
            member_ids=members.get(room_id, {}),
        )
        for room_id in room_ids
    }


async def load_configuration(
    session: AsyncSession,
    room_id: uuid.UUID,
    *,
    timezone: str,
    rules: ExtractionRules,
    should_lock_units: bool = False,
) -> RoomConfiguration:
    """读取单个房间的完整计算配置。

    Args: session, room_id, timezone, rules, should_lock_units。
    """
    found = await load_configurations(
        session,
        [room_id],
        timezone=timezone,
        rules=rules,
        should_lock_units=should_lock_units,
    )
    return found[room_id]

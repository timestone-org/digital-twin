"""提供空调数据集目录、数据源绑定与达标范围管理服务。"""

import re
import uuid
from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import FieldError, ValidationFailed
from lib.logging import get_logger
from platform_server.apps.hvac.crud import (
    ac_data_binding_crud,
    ac_metric_limit_crud,
    ac_unit_crud,
)
from platform_server.apps.hvac.datasets import (
    DATASETS,
    SOURCE_TIME_COLUMN,
    DatasetSpec,
    find_dataset,
    limitable_metric_keys,
    metric_keys,
)
from platform_server.apps.hvac.errors import (
    AcUnitNotFound,
    BindingNotFound,
    DatasetNotFound,
    MetricUnknown,
    SourceObjectInvalid,
    SourceObjectShapeMismatch,
)
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
)
from platform_server.apps.hvac.schemas import (
    AcDataBindingOut,
    AcDataBindingPutIn,
    AcDataBindingsOut,
    DatasetOut,
    DatasetsOut,
    MetricLimitIn,
    MetricLimitOut,
    MetricLimitsOut,
    MetricLimitsPutIn,
    MetricOut,
)
from platform_server.apps.hvac.services.ac_configuration_guard import lock_unit
from platform_server.apps.hvac.services.sessions import Sessions

_logger = get_logger("platform.hvac.ac_data")

# 数据源对象名白名单正则
_SOURCE_OBJECT = re.compile(r"[A-Za-z0-9_]{1,128}")


class SourceDescriber(Protocol):
    """查询外部数据源对象列信息的协议。"""

    async def describe(self, source_object: str) -> dict[str, str]:
        """返回数据源对象的列名与类型映射。Args: source_object。"""
        ...


def list_datasets() -> DatasetsOut:
    """获取可用数据集及其指标目录。"""
    return DatasetsOut(
        items=[
            DatasetOut(
                key=dataset.key,
                name=dataset.name,
                description=dataset.description,
                metrics=[
                    MetricOut(
                        key=metric.key,
                        name=metric.name,
                        unit=metric.unit,
                        group=metric.group,
                        is_limitable=metric.is_limitable,
                        is_charted_by_default=metric.is_charted_by_default,
                    )
                    for metric in dataset.metrics
                ],
            )
            for dataset in DATASETS
        ]
    )


def require_dataset(key: str) -> DatasetSpec:
    """按标识获取数据集定义。

    Args: key。
    """
    dataset = find_dataset(key)
    if dataset is None:
        raise DatasetNotFound("数据集不存在")
    return dataset


def ensure_valid_source_object(name: str) -> str:
    """校验数据源对象名是否符合命名规则。

    Args: name。
    """
    if _SOURCE_OBJECT.fullmatch(name) is None:
        raise SourceObjectInvalid("数据源对象名只允许字母、数字与下划线")
    return name


async def list_bindings(
    session: AsyncSession, *, ac_unit_id: uuid.UUID
) -> AcDataBindingsOut:
    """查询指定空调的全部数据源绑定。

    Args: session, ac_unit_id。
    """
    await _require_ac_unit(session, ac_unit_id)
    rows = await ac_data_binding_crud.list_by_ac_unit(session, ac_unit_id)
    return AcDataBindingsOut(items=[_to_binding_out(row) for row in rows])


async def require_binding(
    session: AsyncSession, *, ac_unit_id: uuid.UUID, dataset: str
) -> AcDataBinding:
    """获取指定空调与数据集的数据源绑定。

    Args: session, ac_unit_id, dataset。
    """
    await _require_ac_unit(session, ac_unit_id)
    require_dataset(dataset)
    binding = await ac_data_binding_crud.find(session, ac_unit_id, dataset)
    if binding is None:
        raise BindingNotFound("这台空调还没有绑定该数据集")
    return binding


async def ensure_source_object_matches(
    reader: SourceDescriber, *, source_object: str, dataset: DatasetSpec
) -> None:
    """校验外部数据源对象存在且包含数据集所需列。

    Args: reader, source_object, dataset。
    """
    columns = await reader.describe(source_object)
    if not columns:
        raise SourceObjectInvalid("数据源对象在外部库中不存在")
    present = {name.lower() for name in columns}
    required = (SOURCE_TIME_COLUMN, *metric_keys(dataset))
    missing = sorted(name for name in required if name.lower() not in present)
    if missing:
        raise SourceObjectShapeMismatch(
            f"数据源对象缺少这些列：{'、'.join(missing)}"
        )


async def put_binding(
    sessions: Sessions,
    reader: SourceDescriber,
    *,
    ac_unit_id: uuid.UUID,
    dataset: str,
    payload: AcDataBindingPutIn,
) -> AcDataBindingOut:
    """创建或更新指定空调数据集的数据源绑定。

    Args: sessions, reader, ac_unit_id, dataset, payload。
    """
    async with sessions.session() as read:
        await _require_ac_unit(read, ac_unit_id)
    spec = require_dataset(dataset)
    source_object = ensure_valid_source_object(payload.source_object)
    await ensure_source_object_matches(
        reader, source_object=source_object, dataset=spec
    )
    async with sessions.session() as session:
        await lock_unit(session, ac_unit_id)
        binding = await ac_data_binding_crud.find(session, ac_unit_id, dataset)
        if binding is None:
            binding = AcDataBinding(
                ac_unit_id=ac_unit_id,
                dataset=dataset,
                source_object=source_object,
            )
            session.add(binding)
        else:
            binding.source_object = source_object
        await session.flush()
        _logger.info(
            "ac_data_binding_set",
            "数据源绑定已设置",
            ac_unit_id=str(ac_unit_id),
            dataset=dataset,
        )
        return _to_binding_out(binding)


async def delete_binding(
    session: AsyncSession, *, ac_unit_id: uuid.UUID, dataset: str
) -> None:
    """幂等解除指定空调数据集的数据源绑定。

    Args: session, ac_unit_id, dataset。
    """
    await lock_unit(session, ac_unit_id)
    require_dataset(dataset)
    binding = await ac_data_binding_crud.find(session, ac_unit_id, dataset)
    if binding is None:
        return
    await ac_data_binding_crud.delete(session, binding)
    _logger.info(
        "ac_data_binding_cleared",
        "数据源绑定已解除",
        ac_unit_id=str(ac_unit_id),
        dataset=dataset,
    )


async def list_metric_limits(
    session: AsyncSession, *, ac_unit_id: uuid.UUID
) -> MetricLimitsOut:
    """查询指定空调的全部达标范围配置。

    Args: session, ac_unit_id。
    """
    await _require_ac_unit(session, ac_unit_id)
    rows = await ac_metric_limit_crud.list_by_ac_unit(session, ac_unit_id)
    return MetricLimitsOut(items=[_to_limit_out(row) for row in rows])


async def put_metric_limits(
    session: AsyncSession, *, ac_unit_id: uuid.UUID, payload: MetricLimitsPutIn
) -> MetricLimitsOut:
    """更新非季节模式空调的达标范围配置。

    Args: session, ac_unit_id, payload。
    """
    unit = await lock_unit(session, ac_unit_id)
    if unit.winter_policy is not None:
        raise ValidationFailed(
            "这台空调已启用冬季，请在季节达标配置中保存两套范围"
        )
    return await replace_metric_limits_locked(
        session, ac_unit_id=ac_unit_id, items=payload.items
    )


async def replace_metric_limits(
    session: AsyncSession, *, ac_unit_id: uuid.UUID, payload: MetricLimitsPutIn
) -> MetricLimitsOut:
    """覆盖式保存指定空调的达标范围配置。

    Args: session, ac_unit_id, payload。
    """
    await lock_unit(session, ac_unit_id)
    return await replace_metric_limits_locked(
        session, ac_unit_id=ac_unit_id, items=payload.items
    )


async def replace_metric_limits_locked(
    session: AsyncSession,
    *,
    ac_unit_id: uuid.UUID,
    items: Sequence[MetricLimitIn],
) -> MetricLimitsOut:
    """在已持锁事务中校验并覆盖保存指定空调的达标范围配置。

    Args: session, ac_unit_id, items。
    """
    wanted = _validated_limits(items)
    await _replace_metric_limits_locked(session, ac_unit_id, wanted)
    return _build_limits_out(wanted)


async def _replace_metric_limits_locked(
    session: AsyncSession,
    ac_unit_id: uuid.UUID,
    wanted: Mapping[str, tuple[Decimal | None, Decimal | None]],
) -> None:
    """在已持锁事务中按差量同步指定空调的达标范围记录。

    Args: session, ac_unit_id, wanted。
    """
    existing = {
        row.metric: row
        for row in await ac_metric_limit_crud.list_by_ac_unit(
            session, ac_unit_id
        )
    }
    for metric, row in existing.items():
        if metric not in wanted:
            await ac_metric_limit_crud.delete(session, row)
    for metric, (lower, upper) in wanted.items():
        row = existing.get(metric)
        if row is None:
            session.add(
                AcMetricLimit(
                    ac_unit_id=ac_unit_id,
                    metric=metric,
                    lower_limit=lower,
                    upper_limit=upper,
                )
            )
        else:
            row.lower_limit = lower
            row.upper_limit = upper
    await session.flush()
    _logger.info(
        "ac_metric_limits_set",
        "达标范围已设置",
        ac_unit_id=str(ac_unit_id),
        metric_count=len(wanted),
    )


_MAX_LIMIT_MAGNITUDE = Decimal("1000000")  # 达标范围绝对值上限
_LIMIT_SCALE = Decimal("0.01")  # 达标范围小数精度


def _validated_limits(
    items: Sequence[MetricLimitIn],
) -> dict[str, tuple[Decimal | None, Decimal | None]]:
    """校验并归一化达标范围配置项。

    Args: items。
    """
    allowed = limitable_metric_keys()
    resolved: dict[str, tuple[Decimal | None, Decimal | None]] = {}
    for index, item in enumerate(items):
        if item.metric not in allowed:
            raise MetricUnknown(f"指标 {item.metric} 不支持配置达标范围")
        if item.metric in resolved:
            raise _field_invalid(index, "duplicated_metric", "指标重复出现")
        if item.lower_limit is None and item.upper_limit is None:
            continue
        for bound in (item.lower_limit, item.upper_limit):
            if bound is not None and (
                not bound.is_finite()
                or abs(bound) >= _MAX_LIMIT_MAGNITUDE
                or bound != bound.quantize(_LIMIT_SCALE)
            ):
                raise _field_invalid(
                    index, "out_of_range", "达标范围最多六位整数、两位小数"
                )
        if (
            item.lower_limit is not None
            and item.upper_limit is not None
            and item.lower_limit > item.upper_limit
        ):
            raise _field_invalid(index, "bounds_inverted", "下限不能高于上限")
        resolved[item.metric] = (
            _quantize_bound(item.lower_limit),
            _quantize_bound(item.upper_limit),
        )
    return resolved


def _quantize_bound(value: Decimal | None) -> Decimal | None:
    """将非空达标边界值量化为两位小数。Args: value。"""
    if value is None:
        return None
    quantized = value.quantize(_LIMIT_SCALE)
    return Decimal("0.00") if quantized == 0 else quantized


def _build_limits_out(
    wanted: Mapping[str, tuple[Decimal | None, Decimal | None]],
) -> MetricLimitsOut:
    """按指标名升序构造达标范围输出模型。Args: wanted。"""
    return MetricLimitsOut(
        items=[
            MetricLimitOut(
                metric=metric,
                lower_limit=_quantize_bound(lower),
                upper_limit=_quantize_bound(upper),
            )
            for metric, (lower, upper) in sorted(wanted.items())
        ]
    )


def _field_invalid(index: int, code: str, message: str) -> ValidationFailed:
    """构造指向指定条目字段的校验异常。

    Args: index, code, message。
    """
    return ValidationFailed(
        message,
        details=(
            FieldError(
                field=f"items[{index}].metric", code=code, message=message
            ),
        ),
    )


async def _require_ac_unit(
    session: AsyncSession, ac_unit_id: uuid.UUID
) -> None:
    """校验指定空调存在。Args: session, ac_unit_id。"""
    if await ac_unit_crud.get(session, ac_unit_id) is None:
        raise AcUnitNotFound("空调不存在")


def _to_binding_out(binding: AcDataBinding) -> AcDataBindingOut:
    """将数据绑定实体转换为输出模型。Args: binding。"""
    return AcDataBindingOut(
        dataset=binding.dataset,
        source_object=binding.source_object,
        created_at=binding.created_at,
        updated_at=binding.updated_at,
    )


def _to_limit_out(row: AcMetricLimit) -> MetricLimitOut:
    """将达标范围实体转换为输出模型。Args: row。"""
    return MetricLimitOut(
        metric=row.metric,
        lower_limit=row.lower_limit,
        upper_limit=row.upper_limit,
    )

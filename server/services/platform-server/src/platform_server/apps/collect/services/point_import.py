"""提供按数据源与编码批量导入点位的能力。"""

from collections.abc import Mapping

from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from lib.errors.base import FieldError
from lib.logging import get_logger
from platform_server.apps.collect.crud import point_crud
from platform_server.apps.collect.errors import PointCodeTaken, PointInvalid
from platform_server.apps.collect.models import CollectPoint
from platform_server.apps.collect.schemas import AddressCheckOut, PointItemIn
from platform_server.apps.collect.schemas.point_import import (
    PointImportIn,
    PointImportItemIn,
    PointImportOut,
)
from platform_server.apps.collect.services import (
    audit,
    point_service,
    source_service,
)
from platform_server.apps.collect.services.address_check import (
    check_addresses,
    raise_if_rejected,
)
from platform_server.apps.collect.services.command_bus import CommandBus
from platform_server.apps.collect.services.http_profile import (
    validate_http_address,
)
from platform_server.apps.collect.services.point_profile import (
    check_modbus_update,
    checked_item,
)
from platform_server.apps.collect.services.presenters import to_point_out
from platform_server.apps.collect.services.transactions import (
    release_read_transaction,
    violated_constraint,
)

_logger = get_logger("platform.collect.point_import")


async def import_points(
    session: AsyncSession,
    *,
    bus: CommandBus,
    payload: PointImportIn,
    actor: audit.AuditActor,
) -> PointImportOut:
    """批量校验并导入点位配置。Args: session, bus, payload, actor。"""
    point_service.raise_if_duplicated_codes(
        [item.code for item in payload.items]
    )
    has_any_address = any(item.address is not None for item in payload.items)
    if not has_any_address:
        result = await _save_import(session, payload, [], actor)
    else:
        addresses, skipped_codes, validated_new = await _import_addresses(
            session, payload
        )
        await release_read_transaction(session)
        checks = (
            await check_addresses(
                bus, source_id=payload.source_id, addresses=list(addresses)
            )
            if addresses
            else []
        )
        raise_if_rejected(checks, field_of=addresses)
        result = await _save_import(
            session,
            payload,
            checks,
            actor,
            skipped_codes=skipped_codes,
            validated_new=validated_new,
        )
    await commit_before_receipt(session)
    _logger.info(
        "collect_points_imported",
        "点位已导入",
        source_id=str(payload.source_id),
        created_count=result.created_count,
        updated_count=result.updated_count,
    )
    return result


async def _import_addresses(
    session: AsyncSession, payload: PointImportIn
) -> tuple[dict[str, str], frozenset[str], dict[str, PointItemIn]]:
    """预检导入项并收集待校验地址、跳过编码与已校验新点位。

    Args: session, payload。
    """
    source = await source_service.require_source(session, payload.source_id)
    points = await point_crud.list_by_codes(
        session, payload.source_id, [item.code for item in payload.items]
    )
    existing = {point.code: point for point in points}
    addresses: dict[str, str] = {}
    skipped_codes: set[str] = set()
    validated_new: dict[str, PointItemIn] = {}
    for position, item in enumerate(payload.items):
        point = existing.get(item.code)
        prefix = f"items[{position}]."
        if point is None:
            validated_new[item.code] = _new_item(
                item, position, source.protocol
            )
        elif payload.is_skipping_existing:
            skipped_codes.add(item.code)
            continue
        else:
            check_modbus_update(source.protocol, point, item, prefix=prefix)
            if item.address is not None:
                validate_http_address(
                    source.protocol, item.address, field=f"{prefix}address"
                )
        if item.address is not None:
            addresses.setdefault(item.address, f"{prefix}address")
    return addresses, frozenset(skipped_codes), validated_new


async def _save_import(
    session: AsyncSession,
    payload: PointImportIn,
    checks: list[AddressCheckOut],
    actor: audit.AuditActor,
    *,
    skipped_codes: frozenset[str] = frozenset(),
    validated_new: Mapping[str, PointItemIn] | None = None,
) -> PointImportOut:
    """保存导入的点位变更并记录审计。

    Args: session, payload, checks, actor, skipped_codes, validated_new。
    """
    source = await source_service.require_source(
        session, payload.source_id, should_lock=True
    )
    found = await point_crud.list_by_codes(
        session,
        payload.source_id,
        [item.code for item in payload.items],
        should_lock=True,
    )
    existing = {point.code: point for point in found}
    points: list[CollectPoint] = []
    created: list[CollectPoint] = []
    updated_count = 0
    for position, item in enumerate(payload.items):
        point = existing.get(item.code)
        if point is None:
            if item.code in skipped_codes:
                raise PointCodeTaken(
                    "导入期间跳过的点位已被并发删除，未做地址校验，请刷新后重试"
                )
            validated = (validated_new or {}).get(item.code) or _new_item(
                item, position, source.protocol
            )
            point = CollectPoint(source_id=source.id, **validated.model_dump())
            point_crud.add(session, point)
            created.append(point)
        elif not payload.is_skipping_existing:
            before = audit.snapshot(point)
            if _apply_item(point, item, source.protocol, position):
                updated_count += 1
                audit.record_update(
                    session, actor, point, before, item.model_fields_set
                )
        points.append(point)
    await _flush_import(session)
    for point in created:
        audit.record_configuration(
            session, actor, point, audit.ConfigurationChange("created")
        )
    return PointImportOut(
        items=[to_point_out(point) for point in points],
        address_checks=checks,
        created_count=len(created),
        updated_count=updated_count,
        unchanged_count=len(points) - len(created) - updated_count,
    )


async def _flush_import(session: AsyncSession) -> None:
    """刷新导入变更并将编码冲突转为业务异常。Args: session。"""
    try:
        await session.flush()
    except IntegrityError as error:
        if violated_constraint(error) != point_service.POINT_CODE_CONSTRAINT:
            raise
        raise PointCodeTaken(
            "导入期间有点位编码被其他请求创建，本批未保存，请刷新后重试"
        ) from error


def _apply_item(
    point: CollectPoint, item: PointImportItemIn, protocol: str, position: int
) -> bool:
    """校验并写入点位发生变化的字段。Args: point, item, protocol, position。"""
    check_modbus_update(protocol, point, item, prefix=f"items[{position}].")
    changes = {
        name: value
        for name, value in item.model_dump(
            exclude_unset=True, exclude={"code"}
        ).items()
        if getattr(point, name) != value
    }
    point_crud.apply_changes(point, changes)
    return bool(changes)


def _new_item(
    item: PointImportItemIn, position: int, protocol: str
) -> PointItemIn:
    """按创建约束校验新增导入点位。Args: item, position, protocol。"""
    try:
        created = PointItemIn.model_validate(
            item.model_dump(exclude_unset=True)
        )
        return checked_item(protocol, created, position)
    except ValidationError as error:
        raise PointInvalid(
            "新增点位需要完整的名称与寻址串",
            details=tuple(
                FieldError(
                    field=(
                        f"items[{position}]."
                        + ".".join(str(part) for part in detail["loc"])
                    ),
                    code=detail["type"],
                    message=detail["msg"],
                )
                for detail in error.errors()
            ),
        ) from error

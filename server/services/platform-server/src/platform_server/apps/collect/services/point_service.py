"""提供采集点位的查询、创建、更新、删除及保留期汇总能力。"""

import uuid
from collections.abc import Sequence

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import AsyncMilvusClient, commit_before_receipt
from lib.errors.base import FieldError
from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.collect.crud import point_crud
from platform_server.apps.collect.crud.point import (
    DEFAULT_ORDER,
    SORTABLE,
    PointLookup,
)
from platform_server.apps.collect.crud.point_semantic_milvus import (
    purge_point_embeddings_milvus,
)
from platform_server.apps.collect.crud.point_semantic_split import (
    purge_point_embeddings,
)
from platform_server.apps.collect.errors import (
    PointCodeTaken,
    PointInvalid,
    PointNotFound,
    SourceNotFound,
)
from platform_server.apps.collect.models import CollectPoint
from platform_server.apps.collect.schemas import (
    AddressCheckOut,
    PointBatchOut,
    PointCreateIn,
    PointItemIn,
    PointOut,
    PointSavedOut,
    PointUpdateIn,
)
from platform_server.apps.collect.services import (
    audit,
    binding_guard,
    source_service,
)
from platform_server.apps.collect.services.address_check import (
    check_addresses,
    raise_if_rejected,
)
from platform_server.apps.collect.services.changes import given_changes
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
from timeseries import compose_node_key

_logger = get_logger("platform.collect.point")
# 点位编码唯一约束
POINT_CODE_CONSTRAINT = "uq_collect_points_source_id_code"
# 点位数据源外键约束
POINT_SOURCE_FK_CONSTRAINT = "fk_collect_points_source_id"


async def list_points(
    session: AsyncSession,
    *,
    lookup: PointLookup,
    page: PageParams,
    sort: str | None,
) -> Page[PointOut]:
    """分页查询采集点位列表。Args: session, lookup, page, sort。"""
    statement = point_crud.order_by_whitelist(
        point_crud.build_query(lookup),
        sort=sort,
        allowed=dict(SORTABLE),
        default=DEFAULT_ORDER,
    )
    rows, total = await point_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    return Page[PointOut](
        items=[to_point_out(row) for row in rows],
        page=page.page,
        size=page.size,
        total=total,
    )


async def create_points(
    session: AsyncSession,
    *,
    bus: CommandBus,
    payload: PointCreateIn,
    actor: audit.AuditActor,
) -> PointBatchOut:
    """校验并批量创建采集点位。Args: session, bus, payload, actor。"""
    raise_if_duplicated_codes([item.code for item in payload.items])
    source = await source_service.require_source(session, payload.source_id)
    items = [
        checked_item(source.protocol, item, index)
        for index, item in enumerate(payload.items)
    ]
    source_id = source.id
    await release_read_transaction(session)
    checks = await check_addresses(
        bus,
        source_id=source_id,
        addresses=[item.address for item in payload.items],
    )
    raise_if_rejected(checks, field_of=_address_fields(payload))
    created = await _insert_points(session, source_id, items)
    for point in created:
        audit.record_configuration(
            session, actor, point, audit.ConfigurationChange("created")
        )
    batch = PointBatchOut(
        items=[to_point_out(item) for item in created], address_checks=checks
    )
    await _commit(session)
    return batch


async def update_point(
    session: AsyncSession,
    *,
    bus: CommandBus,
    point_id: uuid.UUID,
    payload: PointUpdateIn,
    actor: audit.AuditActor,
) -> PointSavedOut:
    """校验并更新指定采集点位。Args: session, bus, point_id, payload, actor。"""
    if payload.address is None:
        point = await require_point(session, point_id, should_lock=True)
        if payload.data_type is not None:
            source = await source_service.require_source(
                session, point.source_id
            )
            check_modbus_update(source.protocol, point, payload)
        check = None
    else:
        point = await require_point(session, point_id)
        source_id = point.source_id
        source = await source_service.require_source(session, source_id)
        protocol = source.protocol
        validate_http_address(protocol, payload.address, field="address")
        check_modbus_update(protocol, point, payload)
        check = await _recheck(
            session, bus, source_id=source_id, address=payload.address
        )
        point = await require_point(session, point_id, should_lock=True)
        if payload.data_type is None:
            check_modbus_update(protocol, point, payload)
    before = audit.snapshot(point)
    point_crud.apply_changes(point, given_changes(payload))
    audit.record_update(session, actor, point, before, payload.model_fields_set)
    await session.flush()
    saved = PointSavedOut(point=to_point_out(point), address_check=check)
    await _commit(session)
    _logger.info("collect_point_updated", "点位已更新", point_id=str(point.id))
    return saved


async def delete_point(
    session: AsyncSession,
    *,
    point_id: uuid.UUID,
    ledger_references: binding_guard.LedgerReferences,
    actor: audit.AuditActor,
    is_forced: bool = False,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> str:
    """删除指定采集点位并清理分库向量嵌入，返回其点位标识。

    Args: session, point_id, ledger_references, actor, is_forced,
        vector_session, vector_client。
    """
    point = await require_point(session, point_id, should_lock=True)
    node_key = compose_node_key(point.source_id, point.code)
    if not is_forced:
        await binding_guard.raise_if_bound(
            session, node_key=node_key, ledger_references=ledger_references
        )
    _logger.info(
        "collect_point_deleted",
        "点位已删除",
        point_id=str(point.id),
        is_forced=is_forced,
    )
    audit.record_configuration(
        session, actor, point, audit.ConfigurationChange("deleted")
    )
    deleted_id = point.id
    await point_crud.delete(session, point)
    await _commit(session)
    await _purge_split_embeddings(
        session, vector_session, vector_client, (deleted_id,)
    )
    return node_key


async def delete_points(
    session: AsyncSession,
    *,
    point_ids: Sequence[uuid.UUID],
    ledger_references: binding_guard.LedgerReferences,
    actor: audit.AuditActor,
    is_forced: bool = False,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> int:
    """批量删除采集点位并清理分库向量嵌入，返回删除数量。

    Args: session, point_ids, ledger_references, actor, is_forced,
        vector_session, vector_client。
    """
    wanted = list(dict.fromkeys(point_ids))
    points = await point_crud.list_by_ids(session, wanted, should_lock=True)
    _raise_if_missing(wanted, points)
    if not is_forced:
        await binding_guard.raise_if_any_bound(
            session,
            points=[_point_ref(point) for point in points],
            ledger_references=ledger_references,
        )
    _logger.info(
        "collect_points_deleted",
        "点位已批量删除",
        point_total=len(points),
        is_forced=is_forced,
    )
    for point in points:
        audit.record_configuration(
            session, actor, point, audit.ConfigurationChange("deleted")
        )
    await point_crud.delete_many(session, wanted)
    await _commit(session)
    await _purge_split_embeddings(
        session, vector_session, vector_client, wanted
    )
    return len(points)


async def require_point(
    session: AsyncSession, point_id: uuid.UUID, *, should_lock: bool = False
) -> CollectPoint:
    """获取指定点位，不存在时抛出未找到错误。

    Args: session, point_id, should_lock。
    """
    point = (
        await point_crud.get_for_update(session, point_id)
        if should_lock
        else await point_crud.get(session, point_id)
    )
    if point is None:
        raise PointNotFound("点位不存在")
    return point


def _raise_if_missing(
    wanted: Sequence[uuid.UUID], found: Sequence[CollectPoint]
) -> None:
    """校验请求的全部点位是否均存在。Args: wanted, found。"""
    known = {point.id for point in found}
    missing = [one for one in wanted if one not in known]
    if not missing:
        return
    raise PointNotFound(
        f"这批里有 {len(missing)} 个点位不存在，可能刚被删掉，请刷新后重试"
    )


def _point_ref(point: CollectPoint) -> binding_guard.PointRef:
    """构造点位绑定校验引用对象。Args: point。"""
    return binding_guard.PointRef(
        point_id=point.id,
        node_key=compose_node_key(point.source_id, point.code),
        name=point.name,
    )


async def _commit(session: AsyncSession) -> None:
    """提交当前点位变更事务。Args: session。"""
    await commit_before_receipt(session)


async def _purge_split_embeddings(
    session: AsyncSession,
    vector_session: AsyncSession | None,
    vector_client: AsyncMilvusClient | None,
    point_ids: Sequence[uuid.UUID],
) -> None:
    """在独立向量库模式下尽力清理已删点位的嵌入记录，避免阻塞主库删除。

    Args: session, vector_session, vector_client, point_ids。
    """
    if not point_ids:
        return
    if vector_client is not None:
        try:
            await purge_point_embeddings_milvus(vector_client, point_ids)
        except Exception as error:
            _logger.warning(
                "collect_point_embeddings_purge_failed",
                "独立向量库点位嵌入清理失败，将在后续巡检时忽略孤儿记录",
                point_total=len(point_ids),
                error_type=type(error).__name__,
            )
        return
    if vector_session is None or vector_session is session:
        return
    try:
        await purge_point_embeddings(vector_session, point_ids)
        await vector_session.commit()
    except Exception as error:
        await vector_session.rollback()
        _logger.warning(
            "collect_point_embeddings_purge_failed",
            "独立向量库点位嵌入清理失败，将在后续巡检时忽略孤儿记录",
            point_total=len(point_ids),
            error_type=type(error).__name__,
        )


async def _recheck(
    session: AsyncSession,
    bus: CommandBus,
    *,
    source_id: uuid.UUID,
    address: str,
) -> AddressCheckOut:
    """在寻址变更时重新校验点位地址。Args: session, bus, source_id, address。"""
    await release_read_transaction(session)
    checks = await check_addresses(
        bus, source_id=source_id, addresses=[address]
    )
    raise_if_rejected(checks, field_of={address: "address"})
    return checks[0]


async def _insert_points(
    session: AsyncSession, source_id: uuid.UUID, items: Sequence[PointItemIn]
) -> list[CollectPoint]:
    """校验编码唯一性并写入一批新点位。Args: session, source_id, items。"""
    await source_service.require_source(session, source_id, should_lock=True)
    codes = [item.code for item in items]
    taken = await point_crud.taken_codes(session, source_id, codes)
    if taken:
        raise PointCodeTaken(
            f"这些点位编码在该数据源下已存在：{'、'.join(sorted(taken))}"
        )
    created = [_new_point(source_id, item) for item in items]
    for point in created:
        point_crud.add(session, point)
    await _flush_new_points(session)
    _logger.info(
        "collect_points_created",
        "点位已创建",
        source_id=str(source_id),
        point_total=len(created),
    )
    return created


async def _flush_new_points(session: AsyncSession) -> None:
    """刷新新点位记录并映射完整性冲突错误。Args: session。"""
    try:
        await session.flush()
    except IntegrityError as error:
        constraint = violated_constraint(error)
        if constraint == POINT_SOURCE_FK_CONSTRAINT:
            raise SourceNotFound("数据源不存在") from error
        if constraint != POINT_CODE_CONSTRAINT:
            raise
        raise PointCodeTaken(
            "有点位编码刚被其他请求创建，本批未保存，请刷新后重试"
        ) from error


def raise_if_duplicated_codes(codes: Sequence[str]) -> None:
    """校验同一批次内是否存在重复点位编码。Args: codes。"""
    seen: dict[str, int] = {}
    for position, code in enumerate(codes):
        first = seen.get(code)
        if first is not None:
            raise PointInvalid(
                "同一批里有重复的点位编码",
                details=(
                    FieldError(
                        field=f"items[{position}].code",
                        code="duplicate_code",
                        message=f"与 items[{first}] 的编码相同",
                    ),
                ),
            )
        seen[code] = position


def _address_fields(payload: PointCreateIn) -> dict[str, str]:
    """构建寻址串到请求字段路径的映射。Args: payload。"""
    fields: dict[str, str] = {}
    for position, item in enumerate(payload.items):
        fields.setdefault(item.address, f"items[{position}].address")
    return fields


def _new_point(source_id: uuid.UUID, item: PointItemIn) -> CollectPoint:
    """根据输入条目构造点位实体。Args: source_id, item。"""
    return CollectPoint(
        source_id=source_id,
        code=item.code,
        name=item.name,
        description=item.description,
        address=item.address,
        data_type=item.data_type,
        unit=item.unit,
        sampling_interval_ms=item.sampling_interval_ms,
        deadband=item.deadband,
        archive_enabled=item.archive_enabled,
        archive_max_interval_ms=item.archive_max_interval_ms,
        archive_retention_days=item.archive_retention_days,
    )


async def strictest_retention_days(
    session: AsyncSession, *, points: Sequence[tuple[uuid.UUID, str]]
) -> int | None:
    """计算指定点位集合中最短的有限归档保留天数。Args: session, points。"""
    found = [
        days
        for days in await point_crud.retention_days_of(session, points)
        if days is not None
    ]
    return min(found) if found else None

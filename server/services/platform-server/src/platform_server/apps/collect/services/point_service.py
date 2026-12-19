"""点位管理面。事务边界在这一层：crud 不提交，api 不写业务。

⚠ 每个写路径都是「先跨进程校验、后开事务落库」。顺序不能倒：事务里禁止外部
IO（database-standard §6），而寻址串校验要往返一趟现场设备。代价是数据源不
存在时会白跑一次往返，这是拿一次浪费换「不在事务里等现场」。
"""

import uuid
from collections.abc import Sequence

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import commit_before_receipt
from lib.errors.base import FieldError
from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.collect.crud import point_crud
from platform_server.apps.collect.crud.point import (
    DEFAULT_ORDER,
    SORTABLE,
    PointLookup,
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
POINT_CODE_CONSTRAINT = "uq_collect_points_source_id_code"
POINT_SOURCE_FK_CONSTRAINT = "fk_collect_points_source_id"


async def list_points(
    session: AsyncSession,
    *,
    lookup: PointLookup,
    page: PageParams,
    sort: str | None,
) -> Page[PointOut]:
    """点位列表。Agent 按名字找点也走它。

    Args: session, lookup, page, sort。
    """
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
    """批量建点。先校验寻址串，再落库。

    Args: session, bus, payload, actor。
    """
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
    """改点位。改了寻址串就重新校验一次。

    Args: session, bus, point_id, payload, actor。
    """
    point = await require_point(session, point_id)
    source_id, address = point.source_id, payload.address
    protocol = None
    if address is not None or payload.data_type is not None:
        source = await source_service.require_source(session, source_id)
        protocol = source.protocol
        if address is not None:
            validate_http_address(protocol, address, field="address")
        check_modbus_update(protocol, point, payload)
    check = await _recheck(session, bus, source_id=source_id, address=address)
    point = await require_point(session, point_id, should_lock=True)
    if protocol is not None:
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
) -> str:
    """删点位，返回它的 `node_key`。

    ⚠ `is_forced` 会跳过引用守卫，强删后大屏和台账将失去该点位的读数。
    Args: session, point_id, ledger_references, actor, is_forced。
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
    await point_crud.delete(session, point)
    await _commit(session)
    return node_key


async def delete_points(
    session: AsyncSession,
    *,
    point_ids: Sequence[uuid.UUID],
    ledger_references: binding_guard.LedgerReferences,
    actor: audit.AuditActor,
    is_forced: bool = False,
) -> int:
    """批量删点，返回删掉几个。

    ⚠ 整批全删或全不删：返回被引用的点位；撞见已删除的点位一律 404。
    Args: session, point_ids, ledger_references, actor, is_forced。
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
    return len(points)


async def require_point(
    session: AsyncSession, point_id: uuid.UUID, *, should_lock: bool = False
) -> CollectPoint:
    """取点位，取不到即 404。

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
    """这一批里有点位不存在就整批 404 并报个数。

    Args: wanted, found。
    """
    known = {point.id for point in found}
    missing = [one for one in wanted if one not in known]
    if not missing:
        return
    raise PointNotFound(
        f"这批里有 {len(missing)} 个点位不存在，可能刚被删掉，请刷新后重试"
    )


def _point_ref(point: CollectPoint) -> binding_guard.PointRef:
    return binding_guard.PointRef(
        point_id=point.id,
        node_key=compose_node_key(point.source_id, point.code),
        name=point.name,
    )


async def _commit(session: AsyncSession) -> None:
    """就地提交。

    ⚠ 不能等依赖退出时再提交：计划变更通知紧跟在路由函数里发出，而 FastAPI 把
    「发响应」放在 yield 依赖的退出栈**里面**——不就地提交，collector 收到通知
    时重拉到的还是旧配置，而它不会再拉第二次。
    Args: session。
    """
    await commit_before_receipt(session)


async def _recheck(
    session: AsyncSession,
    bus: CommandBus,
    *,
    source_id: uuid.UUID,
    address: str | None,
) -> AddressCheckOut | None:
    """本次改了寻址串就校验一次；没改就不打扰现场。

    Args: session, bus, source_id, address。
    """
    if address is None:
        return None
    await release_read_transaction(session)
    checks = await check_addresses(
        bus, source_id=source_id, addresses=[address]
    )
    raise_if_rejected(checks, field_of={address: "address"})
    return checks[0]


async def _insert_points(
    session: AsyncSession, source_id: uuid.UUID, items: Sequence[PointItemIn]
) -> list[CollectPoint]:
    """落库一批点位。编码撞了就整批 409，不部分成功。

    Args: session, source_id, items。
    """
    # ⚠ 跨进程校验寻址时已释放读事务，落库前重锁数据源以串行化并发删源
    await source_service.require_source(session, source_id, should_lock=True)
    raise_if_duplicated_codes([item.code for item in items])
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
    """落这一批。并发撞上同编码按 409 收敛，数据源刚被删按 404 收敛。

    Args: session。
    """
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
    """同一批里撞编码就 400 并指到第二次出现的那一项。新建与导入共用。

    ⚠ 不靠库上的唯一约束兜：一次 flush 里两条同编码会报成一句和字段无关的
    完整性错误，调用方看不出是哪一项写重了。
    Args: codes（按入参顺序）。
    """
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
    """寻址串 → 请求体里的字段路径，供错误 details 指到具体输入框。

    Args: payload。
    """
    fields: dict[str, str] = {}
    for position, item in enumerate(payload.items):
        fields.setdefault(item.address, f"items[{position}].address")
    return fields


def _new_point(source_id: uuid.UUID, item: PointItemIn) -> CollectPoint:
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
    """这批点位里**最短**的那个保留期；一个有下界的都没有时给 None。

    ⚠ 取最短而不是最长：保留期最短的那个点位一到边界就只剩半桶样本，而半桶
    折算出来是个错的数，写出去之后与一个真实的低值长得一模一样。宁可让保留期
    长的那几列少补一段（它们仍可以分开建表回填），也不要留下一格错的数。
    ⚠ 永久保留（`None`）不参与比较：它对下界没有意见，不是「零天」。
    Args: session, points（`(source_id, code)` 对）。
    """
    found = [
        days
        for days in await point_crud.retention_days_of(session, points)
        if days is not None
    ]
    return min(found) if found else None

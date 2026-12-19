"""记录的写侧：录入、编辑、删除，以及写完之后的重算与报脏。

⚠ 改 `ts` 必须**先删后插**：`ts` 是分区键，就地 UPDATE 不合法（§4.3b）。
行标识与录入署名原样带过去，前端持有的引用不会失效。
⚠ 两份 JSONB 都是**合并写**而不是整体覆盖：只覆盖本次显式提交过的录入列，
点位汇总列的采集原值与已删列的残值一律留着（§4.3a）。
⚠ 按周期聚合的台账上录入一行要对齐到桶、并落在采集那一行的 `row_id` 上：
否则同一个桶长出第二行，而两行看起来都对（§14.1 D-B）。
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, tzinfo
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import PermissionDenied
from lib.errors.base import FieldError
from lib.logging import get_logger
from lib.utils.ids import uuid7
from lib.utils.timeutils import to_utc, utcnow
from platform_server.apps.dataset.crud import (
    column_crud,
    record_crud,
)
from platform_server.apps.dataset.crud.table import AGGREGATE_MODE
from platform_server.apps.dataset.errors import (
    DatasetRecordAmbiguous,
    DatasetRecordInvalid,
    DatasetRecordNotFound,
    DatasetRecordSlotTaken,
)
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import (
    RecordCreateIn,
    RecordDeleteOut,
    RecordUpdateIn,
    RecordWriteOut,
)
from platform_server.apps.dataset.services.buckets import (
    COLLECT_SOURCE,
    bucket_interval,
    bucket_start,
    collected_row_id,
)
from platform_server.apps.dataset.services.dirty import (
    DatasetDirtyLog,
    mark_dirty,
)
from platform_server.apps.dataset.services.effective import (
    apply_overrides,
    effective_values,
)
from platform_server.apps.dataset.services.presenters import to_record_out
from platform_server.apps.dataset.services.record_compute import (
    build_scope,
    compute_row,
)
from platform_server.apps.dataset.services.record_history import (
    ComputeScope,
    RowTarget,
    prepare_models,
)
from platform_server.apps.dataset.services.record_values import (
    Actor,
    SanitizedValues,
    merge_overrides,
    merge_values,
    require_filled,
    sanitize,
)
from platform_server.apps.dataset.services.sessions import Sessions
from platform_server.apps.dataset.services.table_service import (
    require_table,
)

# 数据行主键的约束名
_RECORD_KEY = "pk_dataset_records"
_logger = get_logger("platform.dataset.record")


@dataclass(frozen=True)
class RecordWriter:
    """记录写入所需的会话、报脏口、时区和操作人。

    ⚠ 打成一个对象而不是逐个透传：函数的形参上限是 5，而写路径天然还要带上
    会话、路径参数与请求体。
    """

    dirty: DatasetDirtyLog
    timezone: tzinfo
    actor: Actor
    sessions: Sessions
    has_override_permission: bool = False

    async def prepare(
        self, table_id: uuid.UUID
    ) -> tuple[DatasetTable, list[DatasetColumn], ComputeScope]:
        """准备列、公式和固定模型，再开始写入记录。Args: table_id。"""
        async with self.sessions.session() as read:
            table = await require_table(read, table_id)
            columns = await column_crud.list_by_table(read, table_id)
            scope = await build_scope(
                read, columns=columns, timezone=self.timezone
            )
        return table, columns, await prepare_models(self.sessions, scope)


@dataclass(frozen=True)
class RecordLocator:
    """一行的定位：台账 + 行标识 + 数据时间。

    ⚠ 带上 `ts` 才能直接命中 chunk；不带就是跨 chunk 扫描（§6.1）。
    """

    table_id: uuid.UUID
    row_id: uuid.UUID
    ts: datetime | None = None
    is_legacy: bool = False

    @property
    def is_millisecond(self) -> bool:
        """旧查询传入的是完整毫秒。"""
        return (
            self.is_legacy
            and self.ts is not None
            and self.ts.microsecond % 1_000 == 0
        )


async def create_record(
    session: AsyncSession,
    writer: RecordWriter,
    *,
    table_id: uuid.UUID,
    payload: RecordCreateIn,
) -> RecordWriteOut:
    """录入一行。按周期聚合的台账上那个桶已有行时合并进去，口径同编辑。

    Args: session, writer, table_id, payload。
    """
    table, columns, scope = await writer.prepare(table_id)
    values = sanitize(payload.values, columns, actor=writer.actor)
    _require_override_permission(writer, values)
    require_filled(values.values, columns)
    _require_some_value(values, columns)
    slot = await _slot_of(session, writer, table, _stamp(payload.ts))
    if slot.existing is not None:
        record = await _merge_into(session, scope, slot.existing, values)
    else:
        record = await _insert(session, scope, slot, values, writer.actor)
    mark_dirty(session, writer.dirty, table.code)
    _logger.info(
        "dataset_record_created",
        "台账数据行已录入",
        table_id=str(table.id),
        row_id=str(record.row_id),
    )
    return await write_out(session, scope, record)


@dataclass(frozen=True)
class _Slot:
    """新录入的一行落在哪：台账、数据时间、行标识，以及那个桶里已有的行。"""

    table_id: uuid.UUID
    ts: datetime
    row_id: uuid.UUID
    existing: DatasetRecord | None = None


async def _slot_of(
    session: AsyncSession,
    writer: RecordWriter,
    table: DatasetTable,
    stamp: datetime,
) -> _Slot:
    """人工台账原样用给定时刻；按周期聚合的台账对齐到桶、取采集那一行的身份。

    Args: session, writer, table, stamp。
    """
    if table.collect_mode != AGGREGATE_MODE:
        return _Slot(table_id=table.id, ts=stamp, row_id=uuid7())
    bucket = bucket_start(
        stamp,
        interval=bucket_interval(table.collect_interval_ms),
        timezone=_zone_name(writer.timezone),
    )
    row_id = collected_row_id(table.id, bucket)
    existing = await record_crud.get_one(
        session, table_id=table.id, row_id=row_id, ts=bucket
    )
    return _Slot(table_id=table.id, ts=bucket, row_id=row_id, existing=existing)


async def _merge_into(
    session: AsyncSession,
    scope: ComputeScope,
    record: DatasetRecord,
    values: SanitizedValues,
) -> DatasetRecord:
    """把一次录入合并进同一个桶里已有的那一行，口径与编辑相同。

    Args: session, scope, record, values。
    """
    return await _persist(
        session,
        scope,
        record,
        _Draft(
            ts=record.ts,
            values=merge_values(record.values_json, values),
            overrides=merge_overrides(record.overrides_json, values),
        ),
    )


async def _insert(
    session: AsyncSession,
    scope: ComputeScope,
    slot: _Slot,
    values: SanitizedValues,
    actor: Actor,
) -> DatasetRecord:
    """按落点新插一行并算好公式列。

    Args: session, scope, slot, values, actor。
    """
    computed, errors = await compute_row(
        session,
        scope,
        RowTarget(
            table_id=slot.table_id, ts=slot.ts, current_values=values.effective
        ),
    )
    await require_table(session, slot.table_id, lock="reference")
    record = _new_record(slot, values, actor)
    record.computed_json = computed
    record.compute_error = errors or None
    record_crud.add(session, record)
    await _flush_new(session)
    return record


async def _flush_new(session: AsyncSession) -> None:
    """flush 新插的一行；桶上那一行被别的写入抢先占了就报冲突。

    ⚠ 桶上的行标识是确定的：先查后插挡不住同时到的两次写，后到的撞主键。
    ⚠ 超表的约束名带分块前缀（如 `1311_1311_pk_dataset_records`），只能比后缀。
    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        cause = getattr(error.orig, "__cause__", None)
        name = getattr(cause, "constraint_name", None)
        if not (isinstance(name, str) and name.endswith(_RECORD_KEY)):
            raise
        raise DatasetRecordSlotTaken(
            "这个时段刚有人录入，请刷新后再试"
        ) from error


def _require_some_value(
    values: SanitizedValues, columns: Sequence[DatasetColumn]
) -> None:
    """有录入列的台账上，一格值都没有的新行拒收。

    ⚠ 没有录入列的台账除外：只有公式列的行本就不带原值，只有点位列的行由采集
    填、由人工修正改，空着建出来是它的正常形态。
    Args: values, columns。
    """
    has_inputs = any(column.source == "manual" for column in columns)
    has_value = values.overrides or any(
        value is not None for value in values.values.values()
    )
    if not has_inputs or has_value:
        return
    message = "至少填一格"
    raise DatasetRecordInvalid(
        message,
        details=(
            FieldError(field="values", code="empty_record", message=message),
        ),
    )


async def update_record(
    session: AsyncSession,
    writer: RecordWriter,
    *,
    locator: RecordLocator,
    payload: RecordUpdateIn,
) -> RecordWriteOut:
    """改一行的原始值，公式列随之重算。

    Args: session, writer, locator, payload。
    """
    table, columns, scope = await writer.prepare(locator.table_id)
    record = await require_record(session, locator)
    original_ts = record.ts
    values = sanitize(payload.values, columns, actor=writer.actor)
    _require_override_permission(writer, values)
    merged = merge_values(record.values_json, values)
    require_filled(merged, columns)
    overrides = merge_overrides(record.overrides_json, values)
    stamp = record.ts
    if payload.ts is not None:
        requested = to_utc(payload.ts)
        # 旧表单提交原毫秒时间时保留数据库里更精确的原值。
        if not locator.is_millisecond or requested != locator.ts:
            stamp = requested
    _require_bucket_kept(record, stamp)
    saved = await _persist(
        session,
        scope,
        record,
        _Draft(ts=stamp, values=merged, overrides=overrides),
    )
    mark_dirty(session, writer.dirty, table.code)
    _logger.info(
        "dataset_record_updated",
        "台账数据行已更新",
        table_id=str(table.id),
        row_id=str(saved.row_id),
    )
    return await write_out(
        session, scope, saved, affected_since=min(original_ts, saved.ts)
    )


def _require_override_permission(
    writer: RecordWriter, values: SanitizedValues
) -> None:
    """点位列修正或清除必须持有 `dataset:override`，不能借录入/编辑绕过。"""
    if (values.overrides or values.cleared) and not (
        writer.has_override_permission
    ):
        raise PermissionDenied("没有人工修正点位数据的权限")


def _require_bucket_kept(record: DatasetRecord, stamp: datetime) -> None:
    """行标识由桶派生的行（采集行与落在桶上的录入行）不许改数据时间。

    ⚠ 这种行的 row_id 由桶派生：挪走之后下一拍会在原桶再插一行同 row_id 的
    行，按 row_id 取行从此不确定。
    Args: record, stamp。
    """
    if stamp == record.ts:
        return
    is_bucket_row = record.source == COLLECT_SOURCE or (
        record.row_id == collected_row_id(record.table_id, record.ts)
    )
    if not is_bucket_row:
        return
    message = "这一行的数据时间由桶决定，不能改"
    raise DatasetRecordInvalid(
        message,
        details=(FieldError(field="ts", code="ts_immutable", message=message),),
    )


async def delete_record(
    session: AsyncSession, writer: RecordWriter, *, locator: RecordLocator
) -> RecordDeleteOut:
    """删一行。删之前先探一次下游过期——删掉之后就问不出来了。

    Args: session, writer, locator。
    """
    table = await require_table(session, locator.table_id)
    record = await require_record(session, locator)
    columns = await column_crud.list_by_table(session, table.id)
    scope = await build_scope(
        session, columns=columns, timezone=writer.timezone
    )
    has_stale = await _detect_stale(session, scope, record)
    await record_crud.delete_one(session, record)
    mark_dirty(session, writer.dirty, table.code)
    _logger.info(
        "dataset_record_deleted",
        "台账数据行已删除",
        table_id=str(table.id),
        row_id=str(record.row_id),
    )
    return RecordDeleteOut(
        deleted_row_id=record.row_id, has_stale_downstream=has_stale
    )


async def recompute_row(
    session: AsyncSession, scope: ComputeScope, record: DatasetRecord
) -> None:
    """就地重算一行的公式列。

    ⚠ 改完人工修正必须跟着重算：不重算的话，表格会同时显示「修正后的原始值」
    与「按修正前的值算出来的公式值」。
    Args: session, scope, record。
    """
    if scope.plan.is_empty:
        return
    computed, errors = await compute_row(
        session,
        scope,
        RowTarget(
            table_id=record.table_id,
            ts=record.ts,
            exclude_row_id=record.row_id,
            current_values=effective_values(record),
        ),
    )
    record.computed_json = computed
    record.compute_error = errors or None


@dataclass(frozen=True)
class _Draft:
    """编辑之后这一行该长什么样。"""

    ts: datetime
    values: dict[str, Any]
    overrides: dict[str, Any]


async def _persist(
    session: AsyncSession,
    scope: ComputeScope,
    record: DatasetRecord,
    draft: _Draft,
) -> DatasetRecord:
    """把草稿落库：`ts` 变了走先删后插，没变就地改。

    Args: session, scope, record, draft。
    """
    computed, errors = await compute_row(
        session,
        scope,
        RowTarget(
            table_id=record.table_id,
            ts=draft.ts,
            exclude_row_id=record.row_id,
            current_values=apply_overrides(draft.values, draft.overrides),
        ),
    )
    await require_table(session, record.table_id, lock="reference")
    if draft.ts == record.ts:
        record.values_json = draft.values
        record.overrides_json = draft.overrides or None
        record.computed_json = computed
        record.compute_error = errors or None
        await session.flush()
        return record
    moved = _moved_record(record, draft)
    moved.computed_json = computed
    moved.compute_error = errors or None
    await record_crud.delete_one(session, record)
    # ⚠ 删完要把旧实例摘出会话：它还在身份映射里，之后任何一次 flush 都可能
    # 为它发一条 UPDATE，而那一行已经不在了
    session.expunge(record)
    record_crud.add(session, moved)
    await session.flush()
    return moved


def _moved_record(record: DatasetRecord, draft: _Draft) -> DatasetRecord:
    """搬到新时刻上的那一行。

    ⚠ `row_id` 与录入署名原样带过去：前端持有的引用不失效，而「谁录的」这笔账
    也不该因为改了一次数据时间就换人。
    Args: record, draft。
    """
    return DatasetRecord(
        table_id=record.table_id,
        ts=draft.ts,
        row_id=record.row_id,
        values_json=draft.values,
        overrides_json=draft.overrides or None,
        samples_json=record.samples_json,
        source=record.source,
        created_by=record.created_by,
        created_by_name=record.created_by_name,
        created_at=record.created_at,
    )


def _new_record(
    slot: _Slot, values: SanitizedValues, actor: Actor
) -> DatasetRecord:
    """按清洗结果装出一行。

    Args: slot, values, actor。
    """
    return DatasetRecord(
        table_id=slot.table_id,
        ts=slot.ts,
        row_id=slot.row_id,
        values_json=values.values,
        overrides_json=values.overrides or None,
        source="manual",
        created_by=actor.user_id,
        created_by_name=actor.name,
    )


async def write_out(
    session: AsyncSession,
    scope: ComputeScope,
    record: DatasetRecord,
    *,
    affected_since: datetime | None = None,
) -> RecordWriteOut:
    """一次写入的回执，带上「有没有让别的行过期」。

    Args: session, scope, record, affected_since。
    """
    return RecordWriteOut(
        record=to_record_out(record),
        has_stale_downstream=await _detect_stale(
            session, scope, record, affected_since=affected_since
        ),
    )


async def _detect_stale(
    session: AsyncSession,
    scope: ComputeScope,
    record: DatasetRecord,
    *,
    affected_since: datetime | None = None,
) -> bool:
    """这次写入会不会让别的行的公式结果失真。

    ⚠ 整表聚合（`*_ALL`）过期不能只看「之后」：改一行会改掉整列的
    min/max/sum，比它更早的行同样不准了（§5.10）。
    ⚠ 改了 `ts` 往后挪时，原时刻之后、新时刻之前的行都依赖过旧位置，按
    `min(旧 ts, 新 ts)` 探测且排除本行自身。
    Args: session, scope, record, affected_since。
    """
    if scope.plan.needs_whole:
        return await record_crud.has_other_rows(
            session, table_id=record.table_id, row_id=record.row_id
        )
    if scope.plan.needs_history:
        since = record.ts if affected_since is None else affected_since
        return await record_crud.has_rows_after(
            session,
            table_id=record.table_id,
            ts=since,
            exclude_row_id=record.row_id,
        )
    return False


async def require_record(
    session: AsyncSession, locator: RecordLocator
) -> DatasetRecord:
    """取这张台账下的一行，取不到即 404。

    Args: session, locator。
    """
    if locator.is_millisecond or (locator.is_legacy and locator.ts is None):
        matches = await record_crud.legacy_matches(
            session,
            table_id=locator.table_id,
            row_id=locator.row_id,
            millisecond=locator.ts,
        )
        if len(matches) > 1:
            raise DatasetRecordAmbiguous(
                "同一时间范围内有多条数据行，请刷新后使用精确时间定位"
            )
        record = matches[0] if matches else None
    else:
        record = await record_crud.get_one(
            session,
            table_id=locator.table_id,
            row_id=locator.row_id,
            ts=locator.ts,
        )
    if record is None:
        raise DatasetRecordNotFound("这张台账下没有这一行")
    return record


def _zone_name(zone: tzinfo) -> str:
    """桶网格要的时区名。

    Args: zone。
    """
    return zone.key if isinstance(zone, ZoneInfo) else str(zone)


def _stamp(given: datetime | None) -> datetime:
    """数据时间：给了就用给的，没给取此刻。

    ⚠ 一律归一到 UTC aware：客户端可能送上来一个不带时区的串，而 `ts` 是
    `timestamptz` 列——naive 值进不去，报的是驱动层的类型错误。
    Args: given。
    """
    return utcnow() if given is None else to_utc(given)

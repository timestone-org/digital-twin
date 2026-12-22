"""提供台账数据行的录入、编辑、删除与单行公式重算服务。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, tzinfo
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import classify_db_error, dialect_name_of
from lib.errors import PermissionDenied
from lib.errors.base import FieldError
from lib.logging import get_logger
from lib.utils.ids import uuid7
from lib.utils.timeutils import to_utc, utcnow
from platform_server.apps.dataset.crud import (
    column_crud,
    record_crud,
)
from platform_server.apps.dataset.crud.session_route import record_session_of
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
from platform_server.apps.dataset.services.sessions import (
    BorrowedSessions,
    ReadReleasedSessions,
    Sessions,
    release_read_session,
)
from platform_server.apps.dataset.services.table_service import (
    require_table,
)

_RECORD_KEY = "pk_dataset_records"  # 数据行主键约束名
_logger = get_logger("platform.dataset.record")


@dataclass(frozen=True)
class RecordWriter:
    """台账记录写入所需的协作者与权限上下文。"""

    dirty: DatasetDirtyLog
    timezone: tzinfo
    actor: Actor
    sessions: Sessions
    has_override_permission: bool = False

    async def prepare(
        self, table_id: uuid.UUID, *, session: AsyncSession | None = None
    ) -> tuple[DatasetTable, list[DatasetColumn], ComputeScope]:
        """加载目标台账、列定义与公式求值作用域，避免嵌套检出连接或长占事务。

        Args: table_id, session。
        """
        if session is not None:
            can_release = not session.in_transaction()
            table = await require_table(session, table_id)
            columns = await column_crud.list_by_table(session, table_id)
            scope = await build_scope(
                session, columns=columns, timezone=self.timezone
            )
            if can_release:
                session.expunge(table)
                for column in columns:
                    session.expunge(column)
                await release_read_session(session)
                model_sessions: Sessions = ReadReleasedSessions(session)
            else:
                model_sessions = BorrowedSessions(session)
            return table, columns, await prepare_models(model_sessions, scope)
        async with self.sessions.session() as read:
            table = await require_table(read, table_id)
            columns = await column_crud.list_by_table(read, table_id)
            scope = await build_scope(
                read, columns=columns, timezone=self.timezone
            )
        return table, columns, await prepare_models(self.sessions, scope)


@dataclass(frozen=True)
class RecordLocator:
    """台账数据行的定位标识。"""

    table_id: uuid.UUID
    row_id: uuid.UUID
    ts: datetime | None = None
    is_legacy: bool = False

    @property
    def is_millisecond(self) -> bool:
        """判断是否携带兼容毫秒精度的时间定位参数。"""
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
    """录入一条台账记录，目标时间桶已有记录时执行合并更新。

    Args: session, writer, table_id, payload。
    """
    table, columns, scope = await writer.prepare(table_id, session=session)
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
    """待写入数据行的目标位置与同桶已有记录。"""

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
    """解析新记录对应的台账时间桶、行标识及已有记录。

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
    """将录入值合并写入同桶已有的数据行。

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
    """创建并保存一条新台账记录及其公式计算结果。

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
    await _flush_new(record_session_of(session))
    return record


async def _flush_new(session: AsyncSession) -> None:
    """持久化新增记录并将主键冲突转换为槽位占用错误。

    Args: session。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        classified = classify_db_error(
            error, dialect_name=dialect_name_of(session)
        )
        name = classified.constraint_name
        if not (isinstance(name, str) and name.endswith(_RECORD_KEY)):
            raise
        raise DatasetRecordSlotTaken(
            "这个时段刚有人录入，请刷新后再试"
        ) from error


def _require_some_value(
    values: SanitizedValues, columns: Sequence[DatasetColumn]
) -> None:
    """校验存在人工录入列的台账至少填写一项数值。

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
    """更新指定数据行的原始值、时间戳与公式计算结果。

    Args: session, writer, locator, payload。
    """
    table, columns, scope = await writer.prepare(
        locator.table_id, session=session
    )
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
    """校验涉及点位列人工修正的操作具备对应权限。

    Args: writer, values。
    """
    if (values.overrides or values.cleared) and not (
        writer.has_override_permission
    ):
        raise PermissionDenied("没有人工修正点位数据的权限")


def _require_bucket_kept(record: DatasetRecord, stamp: datetime) -> None:
    """校验按桶派生的记录未更改数据时间。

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
    """删除指定数据行并返回是否存在下游过期影响。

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
    """重算并更新单条数据行的公式列结果。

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
    """待持久化的数据行目标字段集合。"""

    ts: datetime
    values: dict[str, Any]
    overrides: dict[str, Any]


async def _persist(
    session: AsyncSession,
    scope: ComputeScope,
    record: DatasetRecord,
    draft: _Draft,
) -> DatasetRecord:
    """计算公式并将草稿更新持久化至目标记录。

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
    record_session = record_session_of(session)
    if draft.ts == record.ts:
        record.values_json = draft.values
        record.overrides_json = draft.overrides or None
        record.computed_json = computed
        record.compute_error = errors or None
        await record_session.flush()
        return record
    moved = _moved_record(record, draft)
    moved.computed_json = computed
    moved.compute_error = errors or None
    await record_crud.delete_one(session, record)
    record_session.expunge(record)
    record_crud.add(session, moved)
    await record_session.flush()
    return moved


def _moved_record(record: DatasetRecord, draft: _Draft) -> DatasetRecord:
    """基于原记录元数据构造迁往新时间的数据行。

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
    """根据落点与清洗结果构造新数据行对象。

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
    """构造包含下游过期探测结果的数据行写入响应。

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
    """判断本次变更是否可能导致其他行的公式结果过期。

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
    """按定位信息读取台账记录，不存在时抛出未找到异常。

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
    """获取时区对象的规范名称。

    Args: zone。
    """
    return zone.key if isinstance(zone, ZoneInfo) else str(zone)


def _stamp(given: datetime | None) -> datetime:
    """将可选输入时间规范化为 UTC 时间戳，缺失时取当前时间。

    Args: given。
    """
    return utcnow() if given is None else to_utc(given)

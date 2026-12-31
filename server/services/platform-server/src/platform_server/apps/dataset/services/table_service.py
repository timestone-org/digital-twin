"""提供数据台账的查询、创建、更新、删除与引用校验服务。"""

import uuid
from typing import Literal

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.errors.base import FieldError
from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.dataset.crud import (
    column_crud,
    formula_crud,
    record_crud,
    table_crud,
)
from platform_server.apps.dataset.crud.session_route import record_store_of
from platform_server.apps.dataset.crud.store import DatasetRecordStore
from platform_server.apps.dataset.crud.table import DEFAULT_ORDER
from platform_server.apps.dataset.errors import (
    DatasetTableCodeTaken,
    DatasetTableInUse,
    DatasetTableNotEmpty,
    DatasetTableNotFound,
)
from platform_server.apps.dataset.models import DatasetTable
from platform_server.apps.dataset.schemas import (
    TableCreateIn,
    TableOut,
    TableSummaryOut,
    TableUpdateIn,
)
from platform_server.apps.dataset.services.changes import given_changes
from platform_server.apps.dataset.services.dirty import (
    DatasetDirtyLog,
    mark_dirty,
)
from platform_server.apps.dataset.services.integrity import flush_unique
from platform_server.apps.dataset.services.latest_cache import (
    DatasetLatestCache,
)
from platform_server.apps.dataset.services.presenters import (
    to_table_out,
    to_table_summary_out,
)

_logger = get_logger("platform.dataset.table")

TABLE_CODE_CONSTRAINT = "uq_dataset_tables_code"  # 台账编码唯一约束名


async def list_tables(
    session: AsyncSession,
    *,
    keyword: str | None,
    page: PageParams,
) -> Page[TableSummaryOut]:
    """分页查询数据台账列表及各表列数。

    Args: session, keyword, page。
    """
    statement = table_crud.build_query(keyword=keyword).order_by(*DEFAULT_ORDER)
    rows, total = await table_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    counts = await table_crud.column_counts(
        session, frozenset(row.id for row in rows)
    )
    return Page[TableSummaryOut](
        items=[
            to_table_summary_out(row, column_count=counts.get(row.id, 0))
            for row in rows
        ],
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_table(session: AsyncSession, table_id: uuid.UUID) -> TableOut:
    """查询单个数据台账详情及其列定义。

    Args: session, table_id。
    """
    table = await require_table(session, table_id)
    return to_table_out(
        table, columns=await column_crud.list_by_table(session, table.id)
    )


async def create_table(
    session: AsyncSession,
    *,
    payload: TableCreateIn,
    latest_cache: DatasetLatestCache | None = None,
) -> TableOut:
    """创建新的数据台账并校验编码唯一性。

    Args: session, payload, latest_cache。
    """
    table = DatasetTable(
        code=payload.code,
        name=payload.name,
        description=payload.description,
        collect_mode=payload.collect_mode,
        collect_interval_ms=payload.collect_interval_ms,
        retention_days=payload.retention_days,
        is_enabled=payload.is_enabled,
    )
    table_crud.add(session, table)
    await flush_unique(
        session,
        constraint=TABLE_CODE_CONSTRAINT,
        taken=DatasetTableCodeTaken(f"台账编码已被占用：{payload.code}"),
    )
    if latest_cache is not None:
        after_commit(session, lambda: latest_cache.invalidate(table.code))
    _logger.info("dataset_table_created", "台账已创建", table_id=str(table.id))
    return to_table_out(table, columns=[])


async def update_table(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    payload: TableUpdateIn,
    dirty: DatasetDirtyLog | None = None,
) -> TableOut:
    """更新指定数据台账的传入字段。

    Args: session, table_id, payload, dirty。
    """
    table = await require_table(session, table_id)
    table_crud.apply_changes(table, given_changes(payload))
    await session.flush()
    if dirty is not None:
        mark_dirty(session, dirty, table.code)
    _logger.info("dataset_table_updated", "台账已更新", table_id=str(table.id))
    return to_table_out(
        table, columns=await column_crud.list_by_table(session, table.id)
    )


async def _cleanup_record_store(
    store: DatasetRecordStore, table_id: uuid.UUID
) -> None:
    """在台账关系记录删除提交后清理外部时序子表，失败仅记录告警。

    Args: store, table_id。
    """
    try:
        deleted_rows = await store.delete_by_table(table_id)
    except Exception as error:
        _logger.warning(
            "dataset_table_record_store_cleanup_failed",
            "台账删除后清理外部时序子表失败",
            table_id=str(table_id),
            error=error,
        )
        return
    _logger.info(
        "dataset_table_record_store_cleaned",
        "台账外部时序子表已清理",
        table_id=str(table_id),
        record_count=deleted_rows,
    )


async def delete_table(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    is_forced: bool = False,
    dirty: DatasetDirtyLog | None = None,
) -> None:
    """删除台账及其历史行，默认检查其他表的公式引用。

    Args: session, table_id, is_forced, dirty。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id, lock="delete")
    if not is_forced:
        has_records = await record_crud.has_rows(session, table.id)
        await _check_deletion(session, table, has_records=has_records)
    record_store = record_store_of(session)
    deleted_rows: int | None = None
    if record_store is None:
        deleted_rows = (
            await record_crud.delete_by_table(session, table.id)
            if is_forced
            else 0
        )
    target_id = table.id
    code = table.code
    await table_crud.delete(session, table)
    if record_store is not None:
        after_commit(
            session, lambda: _cleanup_record_store(record_store, target_id)
        )
    _logger.info(
        "dataset_table_deleted",
        "台账已删除",
        table_id=str(target_id),
        record_count=deleted_rows,
        is_forced=is_forced,
    )
    if dirty is not None:
        mark_dirty(session, dirty, code)


async def _check_deletion(
    session: AsyncSession, table: DatasetTable, *, has_records: bool
) -> None:
    """汇总待删台账的历史数据与外部公式引用影响。

    Args: session, table, has_records。
    """
    details: list[FieldError] = []
    if has_records:
        details.append(
            FieldError(
                field="records",
                code="table_not_empty",
                message="历史数据会被一并删除",
            )
        )
    dependents = await column_crud.external_dependents_of(session, table=table)
    if dependents:
        details.extend(
            FieldError(
                field=f"columns[{owner.code}.{column.key}]",
                code="table_referenced",
                message=f"「{owner.name}」的「{column.name}」将无法从这张台账取数",
            )
            for column, owner in dependents
        )
        raise DatasetTableInUse(
            f"其他台账有 {len(dependents)} 列公式引用这张台账",
            details=tuple(details),
        )
    if details:
        raise DatasetTableNotEmpty(
            "这张台账下还有历史数据", details=tuple(details)
        )


async def resolve_table_code(session: AsyncSession, code: str) -> uuid.UUID:
    """按台账编码解析台账标识，不存在时抛出未找到错误。

    Args: session, code。
    """
    table = await table_crud.get_by_code(session, code)
    if table is None:
        raise DatasetTableNotFound("台账不存在")
    return table.id


async def require_table(
    session: AsyncSession,
    table_id: uuid.UUID,
    *,
    lock: Literal["reference", "delete"] | None = None,
) -> DatasetTable:
    """按标识获取数据台账并按操作类型施加并发保护。

    Args: session, table_id, lock。
    """
    table = (
        await table_crud.get(session, table_id)
        if lock is None
        else await table_crud.get_locked(
            session, table_id, is_deleting=lock == "delete"
        )
    )
    if table is None:
        raise DatasetTableNotFound("台账不存在")
    return table

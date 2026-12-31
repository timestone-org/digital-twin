"""提供台账列的新增、查询、更新、删除与重排服务。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.errors.base import FieldError
from lib.logging import get_logger
from platform_server.apps.collect.services import lock_point_references
from platform_server.apps.dataset.crud import column_crud, formula_crud
from platform_server.apps.dataset.errors import (
    DatasetColumnInUse,
    DatasetColumnKeyTaken,
    DatasetColumnNotFound,
)
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable
from platform_server.apps.dataset.protocols import (
    ColumnSource,
    as_agg_func,
    as_column_source,
)
from platform_server.apps.dataset.schemas import (
    ColumnCreateIn,
    ColumnOut,
    ColumnReorderIn,
    ColumnUpdateIn,
)
from platform_server.apps.dataset.services.changes import given_changes
from platform_server.apps.dataset.services.column_rules import (
    check_formula_present,
    check_point_aggregate,
    check_point_binding,
)
from platform_server.apps.dataset.services.dirty import (
    DatasetDirtyLog,
    mark_dirty,
)
from platform_server.apps.dataset.services.formula_compile import (
    ColumnDraft,
    compile_for_save,
)
from platform_server.apps.dataset.services.integrity import flush_unique
from platform_server.apps.dataset.services.latest_cache import (
    DatasetLatestCache,
)
from platform_server.apps.dataset.services.presenters import to_column_out
from platform_server.apps.dataset.services.table_service import require_table

_logger = get_logger("platform.dataset.column")

COLUMN_KEY_CONSTRAINT = "uq_dataset_columns_table_id_key"  # 列标识唯一约束名


@dataclass(frozen=True)
class ColumnSpec:
    """跨模块共享的台账列基础规格。"""

    key: str
    name: str
    data_type: str
    unit: str


async def list_column_specs(
    session: AsyncSession, *, table_id: uuid.UUID
) -> tuple[ColumnSpec, ...]:
    """查询台账当前列规格列表。

    Args: session, table_id。
    """
    return tuple(
        ColumnSpec(
            key=column.key,
            name=column.name,
            data_type=column.data_type,
            unit=column.unit or "",
        )
        for column in await list_columns(session, table_id=table_id)
    )


async def count_point_references(
    session: AsyncSession, node_keys: Sequence[str]
) -> dict[str, int]:
    """统计各点位被台账列引用的次数。

    Args: session, node_keys。
    """
    return await column_crud.count_point_references(session, node_keys)


async def list_columns(
    session: AsyncSession, *, table_id: uuid.UUID
) -> list[ColumnOut]:
    """查询指定台账的全部列定义。

    Args: session, table_id。
    """
    table = await require_table(session, table_id)
    rows = await column_crud.list_by_table(session, table.id)
    return [to_column_out(row) for row in rows]


async def create_column(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    payload: ColumnCreateIn,
    latest_cache: DatasetLatestCache | None = None,
) -> ColumnOut:
    """在指定台账下创建新列。

    Args: session, table_id, payload, latest_cache。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id, lock="reference")
    columns = await column_crud.list_by_table(session, table.id)
    if any(existing.key == payload.key for existing in columns):
        raise DatasetColumnKeyTaken(f"这张台账下已有同名列：{payload.key}")
    point = check_point_binding(
        source=payload.source, node_key=payload.node_key
    )
    check_formula_present(source=payload.source, formula=payload.formula)
    draft = ColumnDraft(
        key=payload.key,
        name=payload.name,
        source=payload.source,
        formula=payload.formula,
    )
    has_existing_formulas = any(
        existing.source == "formula" and bool(existing.formula)
        for existing in columns
    )
    deps = (
        await compile_for_save(session, columns=columns, draft=draft)
        if draft.is_formula or has_existing_formulas
        else None
    )
    column = _new_column(table.id, payload, _order_of(payload, columns), deps)
    if payload.source == "point" and payload.node_key is not None:
        await lock_point_references(session, [payload.node_key])
    await check_point_aggregate(session, point, payload.agg)
    column_crud.add(session, column)
    await flush_unique(
        session,
        constraint=COLUMN_KEY_CONSTRAINT,
        taken=DatasetColumnKeyTaken(f"这张台账下已有同名列：{payload.key}"),
    )
    if latest_cache is not None:
        after_commit(session, lambda: latest_cache.invalidate(table.code))
    _logger.info(
        "dataset_column_created", "台账列已创建", column_id=str(column.id)
    )
    return to_column_out(column)


async def update_column(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    column_id: uuid.UUID,
    payload: ColumnUpdateIn,
    latest_cache: DatasetLatestCache | None = None,
) -> ColumnOut:
    """更新指定台账列的定义。

    Args: session, table_id, column_id, payload, latest_cache。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id, lock="reference")
    column = await require_column(
        session, table_id=table_id, column_id=column_id, should_lock=True
    )
    source, node_key = _merged_binding(column, payload)
    point = check_point_binding(source=source, node_key=node_key)
    draft = _merged_draft(column, payload, source)
    check_formula_present(source=source, formula=draft.formula)
    column.formula_deps = (
        await compile_for_save(
            session,
            columns=await column_crud.list_by_table(session, column.table_id),
            draft=draft,
        )
        if draft.is_formula
        else None
    )
    await _lock_binding_change(session, column, source, node_key)
    agg = payload.agg if payload.agg is not None else as_agg_func(column.agg)
    if (source, node_key, agg) != (column.source, column.node_key, column.agg):
        await check_point_aggregate(session, point, agg)
    column_crud.apply_changes(column, given_changes(payload))
    if column.source != "point":
        column.node_key = None
    if column.source != "formula":
        column.formula = None
        column.formula_deps = None
    await session.flush()
    if latest_cache is not None:
        after_commit(session, lambda: latest_cache.invalidate(table.code))
    _logger.info(
        "dataset_column_updated", "台账列已更新", column_id=str(column.id)
    )
    return to_column_out(column)


async def _lock_binding_change(
    session: AsyncSession,
    column: DatasetColumn,
    source: ColumnSource,
    node_key: str | None,
) -> None:
    """在点位绑定变更时锁定相关点位引用。

    Args: session, column, source, node_key。
    """
    before = column.node_key if column.source == "point" else None
    after = node_key if source == "point" else None
    if before != after:
        await lock_point_references(
            session, [key for key in (before, after) if key is not None]
        )


async def delete_column(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    column_id: uuid.UUID,
    is_forced: bool = False,
    dirty: DatasetDirtyLog | None = None,
) -> None:
    """删除指定台账列，可按需强制忽略引用校验。

    Args: session, table_id, column_id, is_forced, dirty。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id, lock="delete")
    column = await require_column(
        session, table_id=table.id, column_id=column_id, should_lock=True
    )
    if not is_forced:
        dependents = await column_crud.dependents_of(
            session, table_id=table.id, key=column.key
        )
        external = await column_crud.external_dependents_of(
            session, table=table, key=column.key
        )
        details = (
            *(_dependent_detail(item) for item in dependents),
            *(_external_detail(item, owner) for item, owner in external),
        )
        if details:
            raise DatasetColumnInUse(
                f"还有 {len(details)} 列的公式引用着这一列，请先改公式",
                details=details,
            )
    _logger.info(
        "dataset_column_deleted",
        "台账列已删除",
        column_id=str(column.id),
        dependent_count=None if is_forced else 0,
        is_forced=is_forced,
    )
    await column_crud.delete(session, column)
    if dirty is not None:
        mark_dirty(session, dirty, table.code)


async def reorder_columns(
    session: AsyncSession, *, table_id: uuid.UUID, payload: ColumnReorderIn
) -> list[ColumnOut]:
    """按给定列 ID 顺序调整台账列展示顺序。

    Args: session, table_id, payload。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id)
    ranks = {
        column_id: rank for rank, column_id in enumerate(payload.column_ids)
    }
    columns = await column_crud.list_by_table(session, table.id)
    for column in columns:
        rank = ranks.get(column.id)
        if rank is not None:
            column.order_index = rank
    await session.flush()
    _logger.info(
        "dataset_columns_reordered",
        "台账列已重排",
        table_id=str(table.id),
        column_count=len(ranks),
    )
    ordered = (
        sorted(columns, key=lambda column: column.order_index)
        if len({column.order_index for column in columns}) == len(columns)
        else await column_crud.list_by_table(session, table.id)
    )
    return [to_column_out(column) for column in ordered]


async def require_column(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    column_id: uuid.UUID,
    should_lock: bool = False,
) -> DatasetColumn:
    """获取指定台账下的列定义，不存在时报错。

    Args: session, table_id, column_id, should_lock。
    """
    column = (
        await column_crud.get_for_update(session, table_id, column_id)
        if should_lock
        else await column_crud.get(session, column_id)
    )
    if column is None or column.table_id != table_id:
        raise DatasetColumnNotFound("这张台账下没有这一列")
    return column


def _order_of(payload: ColumnCreateIn, columns: Sequence[DatasetColumn]) -> int:
    """确定新列应使用的展示序号。

    Args: payload, columns。
    """
    if payload.order_index is not None:
        return payload.order_index
    return max((column.order_index for column in columns), default=-1) + 1


def _new_column(
    table_id: uuid.UUID,
    payload: ColumnCreateIn,
    order_index: int,
    deps: dict[str, Any] | None,
) -> DatasetColumn:
    """根据入参构造台账列对象。

    Args: table_id, payload, order_index, deps。
    """
    return DatasetColumn(
        table_id=table_id,
        key=payload.key,
        name=payload.name,
        unit=payload.unit,
        decimals=payload.decimals,
        data_type=payload.data_type,
        source=payload.source,
        agg=payload.agg,
        node_key=payload.node_key,
        formula=payload.formula,
        formula_deps=deps,
        order_index=order_index,
        is_required=payload.is_required,
        default_value=payload.default_value,
    )


def _merged_binding(
    column: DatasetColumn, payload: ColumnUpdateIn
) -> tuple[ColumnSource, str | None]:
    """合并变更后的列来源与点位绑定配置。

    Args: column, payload。
    """
    source = (
        payload.source
        if payload.source is not None
        else as_column_source(column.source)
    )
    node_key = (
        payload.node_key
        if "node_key" in payload.model_fields_set
        else column.node_key
    )
    return source, node_key


def _merged_draft(
    column: DatasetColumn, payload: ColumnUpdateIn, source: ColumnSource
) -> ColumnDraft:
    """合并变更后的列公式草稿信息。

    Args: column, payload, source。
    """
    formula = (
        payload.formula
        if "formula" in payload.model_fields_set
        else column.formula
    )
    return ColumnDraft(
        key=column.key,
        name=payload.name if payload.name is not None else column.name,
        source=source,
        formula=formula,
    )


def _dependent_detail(column: DatasetColumn) -> FieldError:
    """构造同表引用列的错误详情。

    Args: column。
    """
    return FieldError(
        field=f"columns[{column.key}]",
        code="column_referenced",
        message=f"{column.name} 的公式引用了这一列",
    )


def _external_detail(column: DatasetColumn, owner: DatasetTable) -> FieldError:
    """构造跨表引用列的错误详情。

    Args: column, owner。
    """
    return FieldError(
        field=f"columns[{owner.code}.{column.key}]",
        code="column_referenced",
        message=f"{owner.name} 的 {column.name} 的公式引用了这一列",
    )

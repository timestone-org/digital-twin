"""列管理面。事务边界在这一层：crud 不提交，api 不写业务。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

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
from platform_server.apps.dataset.services.formula_compile import (
    ColumnDraft,
    compile_for_save,
)
from platform_server.apps.dataset.services.integrity import flush_unique
from platform_server.apps.dataset.services.presenters import to_column_out
from platform_server.apps.dataset.services.table_service import require_table

_logger = get_logger("platform.dataset.column")

# 同表列 key 的唯一约束名，命名规约生成
COLUMN_KEY_CONSTRAINT = "uq_dataset_columns_table_id_key"


@dataclass(frozen=True)
class ColumnSpec:
    """一列的最小对外形态：跨模块取数只需要这四样，纯数据。"""

    key: str
    name: str
    data_type: str
    unit: str


async def list_column_specs(
    session: AsyncSession, *, table_id: uuid.UUID
) -> tuple[ColumnSpec, ...]:
    """一张台账**当前**的列清单，按展示序。

    ⚠ 取数必须按它投影：已删列的残值刻意留在 `values_json` 里（一次编辑不承担
    清理历史数据的职责，§4.4a），直接把 values 展开成矩阵会长出幽灵列，且不同
    年份的行列集合还不一样。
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
    """只返回引用计数，采集权限不用连带授出台账查看权限。

    Args: session, node_keys。
    """
    return await column_crud.count_point_references(session, node_keys)


async def list_columns(
    session: AsyncSession, *, table_id: uuid.UUID
) -> list[ColumnOut]:
    """一张台账的全部列。集合有界（一张表的列数有限），故不分页。

    Args: session, table_id。
    """
    table = await require_table(session, table_id)
    rows = await column_crud.list_by_table(session, table.id)
    return [to_column_out(row) for row in rows]


async def create_column(
    session: AsyncSession, *, table_id: uuid.UUID, payload: ColumnCreateIn
) -> ColumnOut:
    """新增一列。key 撞了就 409，点位汇总列必须绑一个形状合法的点位。

    Args: session, table_id, payload。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id, lock="reference")
    if await column_crud.get_by_key(session, table.id, payload.key) is not None:
        raise DatasetColumnKeyTaken(f"这张台账下已有同名列：{payload.key}")
    point = check_point_binding(
        source=payload.source, node_key=payload.node_key
    )
    check_formula_present(source=payload.source, formula=payload.formula)
    deps = await compile_for_save(
        session,
        columns=await column_crud.list_by_table(session, table.id),
        draft=ColumnDraft(
            key=payload.key,
            name=payload.name,
            source=payload.source,
            formula=payload.formula,
        ),
    )
    column = _new_column(
        table.id, payload, await _order_of(session, payload, table.id), deps
    )
    if payload.source == "point" and payload.node_key is not None:
        await lock_point_references(session, [payload.node_key])
    await check_point_aggregate(session, point, payload.agg)
    column_crud.add(session, column)
    await flush_unique(
        session,
        constraint=COLUMN_KEY_CONSTRAINT,
        taken=DatasetColumnKeyTaken(f"这张台账下已有同名列：{payload.key}"),
    )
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
) -> ColumnOut:
    """改一列。缺省的字段不动。

    Args: session, table_id, column_id, payload。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    await require_table(session, table_id, lock="reference")
    column = await require_column(
        session, table_id=table_id, column_id=column_id, should_lock=True
    )
    changes = given_changes(payload)
    source, node_key = _merged_binding(column, changes)
    point = check_point_binding(source=source, node_key=node_key)
    draft = _merged_draft(column, changes, source)
    check_formula_present(source=source, formula=draft.formula)
    column.formula_deps = await compile_for_save(
        session,
        columns=await column_crud.list_by_table(session, column.table_id),
        draft=draft,
    )
    await _lock_binding_change(session, column, source, node_key)
    agg = as_agg_func(changes.get("agg", column.agg))
    if (source, node_key, agg) != (column.source, column.node_key, column.agg):
        await check_point_aggregate(session, point, agg)
    column_crud.apply_changes(column, changes)
    await session.flush()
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
    """只在列改绑或解绑时锁住新旧点位键。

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
) -> None:
    """删一列。还被别的列的公式引用着就 409 并列出那些列；`force` 跳过守卫。

    ⚠ `is_forced` 是显式跳过这道守卫：引用它的那几列会就此算不出数，界面要在
    二次确认里把这句话说出来。
    Args: session, table_id, column_id, is_forced。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id, lock="delete")
    column = await require_column(
        session, table_id=table.id, column_id=column_id, should_lock=True
    )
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
    if details and not is_forced:
        raise DatasetColumnInUse(
            f"还有 {len(details)} 列的公式引用着这一列，请先改公式",
            details=details,
        )
    _logger.info(
        "dataset_column_deleted",
        "台账列已删除",
        column_id=str(column.id),
        dependent_count=len(details),
        is_forced=is_forced,
    )
    await column_crud.delete(session, column)


async def reorder_columns(
    session: AsyncSession, *, table_id: uuid.UUID, payload: ColumnReorderIn
) -> list[ColumnOut]:
    """按给定顺序整体重排。名单外的列静默保持原样。

    Args: session, table_id, payload。
    """
    await formula_crud.lock_definitions(session, is_editing_library=False)
    table = await require_table(session, table_id)
    ranks = {
        column_id: rank for rank, column_id in enumerate(payload.column_ids)
    }
    for column in await column_crud.list_by_table(session, table.id):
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
    return await list_columns(session, table_id=table.id)


async def require_column(
    session: AsyncSession,
    *,
    table_id: uuid.UUID,
    column_id: uuid.UUID,
    should_lock: bool = False,
) -> DatasetColumn:
    """取这张台账下的一列，取不到即 404。

    ⚠ 列属于别的台账时同样报 404 而不是 403：拿 403 回答等于告诉调用方
    「这个 id 存在，只是不在你说的那张表下」（api-contract §3.3）。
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


async def _order_of(
    session: AsyncSession, payload: ColumnCreateIn, table_id: uuid.UUID
) -> int:
    """新列的排序号：给了就用给的，没给就排到最后。

    Args: session, payload, table_id。
    """
    if payload.order_index is not None:
        return payload.order_index
    return await column_crud.next_order_index(session, table_id)


def _new_column(
    table_id: uuid.UUID,
    payload: ColumnCreateIn,
    order_index: int,
    deps: dict[str, Any] | None,
) -> DatasetColumn:
    """按入参装出一行列定义。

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
    column: DatasetColumn, changes: dict[str, Any]
) -> tuple[ColumnSource, str | None]:
    """把本次变更叠到现值上，得到要校验的那一对。

    ⚠ 只看入参会漏掉「改 source 不改 node_key」这一路：一列从人工录入改成
    点位汇总却没给点位，入参层看不出任何问题。
    Args: column, changes。
    """
    source = changes.get("source")
    node_key = changes.get("node_key", column.node_key)
    return (
        as_column_source(source if isinstance(source, str) else column.source),
        node_key if isinstance(node_key, str) else None,
    )


def _merged_draft(
    column: DatasetColumn, changes: dict[str, Any], source: ColumnSource
) -> ColumnDraft:
    """把本次变更叠到现值上，得到要试编译的那一列。

    ⚠ 只看入参会漏掉「改 source 不改 formula」这一路：一列从人工录入改成公式
    列却没给公式，入参层看不出任何问题。
    Args: column, changes, source。
    """
    formula = changes.get("formula", column.formula)
    name = changes.get("name", column.name)
    return ColumnDraft(
        key=column.key,
        name=name if isinstance(name, str) else column.name,
        source=source,
        formula=formula if isinstance(formula, str) else None,
    )


def _dependent_detail(column: DatasetColumn) -> FieldError:
    """把一列引用者摊成字段级说明。

    Args: column。
    """
    return FieldError(
        field=f"columns[{column.key}]",
        code="column_referenced",
        message=f"{column.name} 的公式引用了这一列",
    )


def _external_detail(column: DatasetColumn, owner: DatasetTable) -> FieldError:
    """把别的台账里的引用者摊成字段级说明，路径带上台账编码。

    Args: column, owner。
    """
    return FieldError(
        field=f"columns[{owner.code}.{column.key}]",
        code="column_referenced",
        message=f"{owner.name} 的 {column.name} 的公式引用了这一列",
    )

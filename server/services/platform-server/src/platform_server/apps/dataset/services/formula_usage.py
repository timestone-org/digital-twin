"""提供库公式直接与间接引用关系的追踪能力。"""

from collections import defaultdict
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.dataset.formula import FormulaError, FormulaLibrary
from platform_server.apps.dataset.formula.tokens import substitute_macros
from platform_server.apps.dataset.models import DatasetColumn, DatasetTable
from platform_server.apps.dataset.schemas import FormulaUsageOut
from platform_server.apps.dataset.services.formula_library import load_library

_logger = get_logger("platform.dataset.library")


async def find_usages(
    session: AsyncSession,
    code: str,
    library: FormulaLibrary | None = None,
    *,
    dependents: Sequence[str] | None = None,
) -> list[FormulaUsageOut]:
    """查询引用指定库公式或其调用方的台账列。

    Args: session, code, library, dependents。
    """
    if dependents is None:
        snapshot = (
            library if library is not None else await load_library(session)
        )
        resolved: Sequence[str] = dependent_codes(code, snapshot)
    else:
        resolved = dependents
    codes = {code, *resolved}
    rows = await session.execute(
        select(DatasetColumn, DatasetTable)
        .join(DatasetTable, DatasetTable.id == DatasetColumn.table_id)
        .where(DatasetColumn.source == "formula")
        .order_by(
            DatasetTable.name,
            DatasetTable.code,
            DatasetColumn.order_index,
            DatasetColumn.key,
        )
    )
    found: list[FormulaUsageOut] = []
    for column, table in rows.tuples():
        calls = _calls(column.formula or "")
        if codes.intersection(calls):
            found.append(_usage_of(column, table, is_direct=code in calls))
    return found


def dependent_codes(code: str, library: FormulaLibrary) -> list[str]:
    """查询直接或间接依赖指定库公式的其他公式标识。

    Args: code, library。
    """
    callers: dict[str, set[str]] = defaultdict(set)
    for entry in library.entries.values():
        for called in _calls(entry.expression):
            callers[called].add(entry.code)
    seen = {code}
    pending = [code]
    while pending:
        unseen = callers[pending.pop()] - seen
        seen.update(unseen)
        pending.extend(unseen)
    return sorted(seen - {code})


def _calls(expression: str) -> set[str]:
    """提取公式表达式中的具名库公式调用标识。

    Args: expression。
    """
    try:
        _, names = substitute_macros(expression)
    except FormulaError:
        _logger.info("dataset_formula_usage_unparsed", "库公式调用标记不完整")
        return set()
    return set(names.values())


def _usage_of(
    column: DatasetColumn, table: DatasetTable, *, is_direct: bool
) -> FormulaUsageOut:
    """构造台账列对库公式的引用信息。

    Args: column, table, is_direct。
    """
    return FormulaUsageOut(
        table_id=table.id,
        table_code=table.code,
        table_name=table.name,
        column_id=column.id,
        column_key=column.key,
        column_name=column.name,
        formula=column.formula or "",
        is_direct=is_direct,
    )

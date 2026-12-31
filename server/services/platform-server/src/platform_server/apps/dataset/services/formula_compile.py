"""提供列保存时的整表公式试编译与依赖生成（docs/DATASET_DESIGN.md §5.8）。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors.base import FieldError
from platform_server.apps.dataset.crud import table_crud
from platform_server.apps.dataset.errors import DatasetFormulaInvalid
from platform_server.apps.dataset.formula import (
    ColumnFormula,
    ComputePlan,
    FormulaError,
    FormulaLibrary,
    build_plan,
)
from platform_server.apps.dataset.models import DatasetColumn
from platform_server.apps.dataset.services.formula_library import library_for


@dataclass(frozen=True)
class ColumnDraft:
    """表示待保存的台账列草稿。"""

    key: str
    name: str
    source: str
    formula: str | None

    @property
    def is_formula(self) -> bool:
        """判断该草稿是否为公式列。"""
        return self.source == "formula" and bool(self.formula)


async def compile_for_save(
    session: AsyncSession,
    *,
    columns: Sequence[DatasetColumn],
    draft: ColumnDraft,
) -> dict[str, Any] | None:
    """试编译整表公式并返回待保存列的依赖信息。

    Args: session, columns（现有列）, draft。
    """
    known_keys = {column.key for column in columns} | {draft.key}
    plan = _built(
        _entries(columns, draft),
        known_keys=known_keys,
        known_tables=await table_crud.all_codes(session),
        library=await library_for(session, columns, extra=draft.formula),
    )
    reason = plan.failures.get(draft.key)
    if reason is not None:
        raise _invalid(reason)
    if not draft.is_formula:
        return None
    deps = plan.parsed[draft.key].deps
    codes = deps.external_table_codes
    if codes:
        existing = await table_crud.lock_reference_codes(session, codes)
        if missing := sorted(codes - existing):
            raise _invalid(f"引用了不存在的台账：{'、'.join(missing)}")
    return deps.to_json()


def _entries(
    columns: Sequence[DatasetColumn], draft: ColumnDraft
) -> list[ColumnFormula]:
    """合成包含草稿在内的待编译公式列表。

    Args: columns, draft。
    """
    found: dict[str, ColumnFormula] = {}
    for column in columns:
        if column.source == "formula" and column.formula:
            found[column.key] = ColumnFormula(
                key=column.key, name=column.name, formula=column.formula
            )
    found.pop(draft.key, None)
    if draft.is_formula and draft.formula is not None:
        found[draft.key] = ColumnFormula(
            key=draft.key, name=draft.name, formula=draft.formula
        )
    return sorted(found.values(), key=lambda item: item.key)


def _built(
    entries: Sequence[ColumnFormula],
    *,
    known_keys: set[str],
    known_tables: frozenset[str],
    library: FormulaLibrary,
) -> ComputePlan:
    """执行公式编译计划构建并转换公式错误。

    Args: entries, known_keys, known_tables, library。
    """
    try:
        return build_plan(
            entries,
            known_keys,
            known_tables=known_tables,
            library=library,
        )
    except FormulaError as error:
        raise _invalid(str(error)) from error


def _invalid(reason: str) -> DatasetFormulaInvalid:
    """构造公式校验失败的业务异常。

    Args: reason。
    """
    return DatasetFormulaInvalid(
        reason,
        details=(FieldError(field="formula", code="invalid", message=reason),),
    )

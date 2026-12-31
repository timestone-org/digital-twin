"""提供公式库定义快照加载与出厂预设初始化（docs/DATASET_DESIGN.md §5.11）。"""

from collections.abc import Iterable, Sequence
from typing import Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging import get_logger
from platform_server.apps.dataset.builtin_formulas import BUILTIN_FORMULAS
from platform_server.apps.dataset.crud import formula_crud
from platform_server.apps.dataset.formula import (
    EMPTY_LIBRARY,
    PARAM_COLUMN,
    FormulaLibrary,
    FxEntry,
    FxParam,
)
from platform_server.apps.dataset.models import DatasetColumn, DatasetFormula

_logger = get_logger("platform.dataset.library")

FX_MARK = "@"  # 库公式调用前缀


def entry_of(row: DatasetFormula) -> FxEntry:
    """将公式库记录转换为引擎条目对象。

    Args: row。
    """
    return FxEntry(
        code=row.code,
        name=row.name,
        expression=row.expression,
        params=tuple(_params_of(row)),
        category=row.category,
        description=row.description or "",
        is_enabled=row.is_enabled,
    )


def params_to_json(params: Iterable[FxParam]) -> list[dict[str, Any]]:
    """将公式形参集合序列化为存储结构。

    Args: params。
    """
    return [
        {
            "name": param.name,
            "kind": param.kind,
            "label": param.label,
            "hint": param.hint,
            "default": param.default,
        }
        for param in params
    ]


async def load_library(session: AsyncSession) -> FormulaLibrary:
    """加载包含停用条目在内的公式库快照。

    Args: session。
    """
    rows = await formula_crud.list_all(session)
    return FormulaLibrary.of([entry_of(row) for row in rows])


async def load_entry(session: AsyncSession, code: str) -> FxEntry | None:
    """按公式标识加载单条公式库条目。

    Args: session, code。
    """
    row = await formula_crud.get_by_code(session, code)
    return None if row is None else entry_of(row)


def uses_library(
    columns: Sequence[DatasetColumn], *, extra: str | None = None
) -> bool:
    """判断台账列或草稿是否引用了库公式。

    Args: columns, extra（待校验公式原文）。
    """
    if extra is not None and FX_MARK in extra:
        return True
    return any(
        FX_MARK in (column.formula or "")
        for column in columns
        if column.source == "formula"
    )


async def library_for(
    session: AsyncSession,
    columns: Sequence[DatasetColumn],
    *,
    extra: str | None = None,
) -> FormulaLibrary:
    """按引用需求获取公式库快照。

    Args: session, columns, extra。
    """
    if not uses_library(columns, extra=extra):
        return EMPTY_LIBRARY
    return await load_library(session)


async def seed_builtin_formulas(session: AsyncSession) -> int:
    """补齐缺失的出厂预设公式并返回新增数量。

    Args: session。
    """
    existing = {row.code for row in await formula_crud.list_all(session)}
    added = 0
    for entry in BUILTIN_FORMULAS:
        if entry.code in existing:
            continue
        formula_crud.add(session, _preset_row(entry))
        added += 1
    await session.flush()
    return added


def _preset_row(entry: FxEntry) -> DatasetFormula:
    """构造出厂预设公式的存储记录。

    Args: entry。
    """
    return DatasetFormula(
        code=entry.code,
        name=entry.name,
        category=entry.category,
        expression=entry.expression,
        params_json=params_to_json(entry.params),
        description=entry.description or None,
        is_builtin=True,
        is_enabled=True,
    )


def _params_of(row: DatasetFormula) -> list[FxParam]:
    """解析记录中的公式形参列表。

    Args: row。
    """
    found: list[FxParam] = []
    for item in row.params_json:
        param = _param_of(item)
        if param is None:
            _logger.warning(
                "dataset_formula_param_skipped",
                "库公式的形参表里有一项不合法，已跳过",
                code=row.code,
            )
            continue
        found.append(param)
    return found


def _param_of(item: Any) -> FxParam | None:
    """解析单个公式形参定义。

    Args: item。
    """
    if not isinstance(item, dict):
        return None
    raw = cast("dict[str, Any]", item)
    name = raw.get("name")
    if not isinstance(name, str) or not name:
        return None
    kind = raw.get("kind")
    return FxParam(
        name=name,
        kind=kind if isinstance(kind, str) else PARAM_COLUMN,
        label=_text(raw.get("label")),
        hint=_text(raw.get("hint")),
        default=raw.get("default"),
    )


def _text(value: Any) -> str:
    """提取可选文本字段值。

    Args: value。
    """
    return value if isinstance(value, str) else ""

"""提供公式函数目录查询、语法校验与样例试算服务。

设计参考：docs/DATASET_DESIGN.md §6.1。
"""

import ast
import uuid
from collections.abc import Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud import column_crud, table_crud
from platform_server.apps.dataset.formula import (
    CATEGORIES,
    OPERATORS,
    RULES,
    WINDOW_UNITS,
    ColumnLabel,
    EvalContext,
    ExternalKey,
    FormulaError,
    ParsedFormula,
    build_catalog,
    build_externals,
    empty_cache,
    evaluate,
    parse_formula,
    to_notation,
    to_plain_text,
)
from platform_server.apps.dataset.formula.values import is_blank
from platform_server.apps.dataset.models import DatasetColumn
from platform_server.apps.dataset.protocols import (
    as_column_source,
    as_column_type,
)
from platform_server.apps.dataset.schemas import (
    CatalogChoiceOut,
    CatalogFunctionOut,
    FormulaColumnOut,
    FormulaDepsOut,
    FormulaFunctionsOut,
    FormulaPreviewIn,
    FormulaPreviewOut,
    FormulaTableOut,
    FormulaValidateIn,
    FormulaValidateOut,
)
from platform_server.apps.dataset.services import analysis_provider
from platform_server.apps.dataset.services.formula_cycles import (
    check_no_cycle,
)
from platform_server.apps.dataset.services.formula_library import (
    library_for,
    load_library,
)
from platform_server.apps.dataset.services.sessions import BorrowedSessions
from platform_server.apps.dataset.services.table_service import require_table


async def get_functions(
    session: AsyncSession, *, table_id: uuid.UUID
) -> FormulaFunctionsOut:
    """获取函数目录以及指定台账可引用的列、表和库公式。

    Args: session, table_id。
    """
    table = await require_table(session, table_id)
    columns = await column_crud.list_by_table(session, table.id)
    catalog = build_catalog(await load_library(session))
    tables = await table_crud.list_all(session)
    return FormulaFunctionsOut(
        categories=[_choice(item) for item in CATEGORIES],
        functions=[
            CatalogFunctionOut(
                name=item.doc.name,
                category=item.doc.category,
                signature=item.doc.signature,
                description=item.doc.description,
                example=item.doc.example,
                args=list(item.doc.args),
                min_args=item.min_args,
                max_args=item.max_args,
            )
            for item in catalog.functions
        ],
        operators=[_choice(item) for item in OPERATORS],
        window_units=[_choice(item) for item in WINDOW_UNITS],
        rules=list(RULES),
        columns=[_column_out(column) for column in columns],
        tables=[
            FormulaTableOut(code=item.code, name=item.name)
            for item in tables
            if item.id != table.id
        ],
        library=list(catalog.library),
    )


async def validate_formula(
    session: AsyncSession, *, table_id: uuid.UUID, payload: FormulaValidateIn
) -> FormulaValidateOut:
    """校验公式的语法、引用合法性与循环依赖。

    Args: session, table_id, payload。
    """
    table = await require_table(session, table_id)
    columns = await column_crud.list_by_table(session, table.id)
    try:
        parsed = await _parse_against(session, columns, payload)
        check_no_cycle(columns, key=payload.column_key, deps=parsed.deps)
    except FormulaError as error:
        return FormulaValidateOut(is_ok=False, error=str(error))
    notation, notation_text = _render(parsed, columns)
    return FormulaValidateOut(
        is_ok=True,
        deps=FormulaDepsOut.model_validate(parsed.deps.to_json()),
        notation=notation,
        notation_text=notation_text,
    )


async def preview_formula(
    session: AsyncSession, *, table_id: uuid.UUID, payload: FormulaPreviewIn
) -> FormulaPreviewOut:
    """使用样例值试算公式并返回缺失项与历史引用清单。

    设计参考：docs/DATASET_DESIGN.md §7.13。
    Args: session, table_id, payload。
    """
    table = await require_table(session, table_id)
    columns = await column_crud.list_by_table(session, table.id)
    try:
        parsed = await _parse_against(session, columns, payload)
        cache = empty_cache()
        cache.models = await analysis_provider.load_preview_models(
            BorrowedSessions(session),
            frozenset(reference.code for reference in parsed.deps.model),
        )
        externals = build_externals(parsed.deps, cache, None)
        value = evaluate(
            parsed,
            EvalContext(values=dict(payload.values), externals=externals),
        )
    except FormulaError as error:
        return FormulaPreviewOut(is_ok=False, error=str(error))
    missing = sorted(
        key for key in parsed.deps.same_row if is_blank(payload.values.get(key))
    )
    return FormulaPreviewOut(
        is_ok=True,
        value=value,
        missing=missing,
        should_suggest_sum=bool(
            value is None and missing and _is_pure_addition(parsed)
        ),
        history_refs=sorted(
            _describe(key) for key in externals if key[0] != "model"
        ),
    )


async def _parse_against(
    session: AsyncSession,
    columns: Sequence[DatasetColumn],
    payload: FormulaValidateIn | FormulaPreviewIn,
) -> ParsedFormula:
    """按台账的已知列与已知表解析公式草稿。

    Args: session, columns, payload。
    """
    known_keys = {column.key for column in columns}
    if payload.column_key is not None:
        known_keys.add(payload.column_key)
    parsed = parse_formula(
        payload.formula,
        known_keys,
        library=await library_for(session, (), extra=payload.formula),
    )
    if parsed.deps.external_table_codes:
        known_tables = await table_crud.all_codes(session)
        missing = sorted(parsed.deps.external_table_codes - known_tables)
        if missing:
            raise FormulaError(f"引用了不存在的台账：{'、'.join(missing)}")
    return parsed


def _render(
    parsed: ParsedFormula, columns: Sequence[DatasetColumn]
) -> tuple[dict[str, object] | None, str | None]:
    """渲染公式的记号树与可读文本（docs/DATASET_DESIGN.md §5.9）。

    Args: parsed, columns。
    """
    labels = {
        column.key: ColumnLabel(name=column.name, unit=column.unit)
        for column in columns
    }
    try:
        notation = to_notation(parsed, labels)
        return notation, to_plain_text(notation)
    except Exception:
        return None, None


def _choice(item: tuple[str, str]) -> CatalogChoiceOut:
    """构造目录选项输出对象。

    Args: item。
    """
    return CatalogChoiceOut(value=item[0], label=item[1])


def _column_out(column: DatasetColumn) -> FormulaColumnOut:
    """构造公式可引用列的输出对象。

    Args: column。
    """
    return FormulaColumnOut(
        key=column.key,
        name=column.name,
        unit=column.unit,
        data_type=as_column_type(column.data_type),
        source=as_column_source(column.source),
    )


def _describe(key: ExternalKey) -> str:
    """将历史引用键格式化为公式文本表示。

    Args: key。
    """
    kind = key[0]
    if kind == "prev":
        tail = "" if key[2] == 1 else f", {key[2]}"
        return f"PREV({{{key[1]}}}{tail})"
    if kind == "win":
        return f"{key[1]}({{{key[2]}}}, '{key[3]}')"
    if kind == "all":
        return f"{key[1]}({{{key[2]}}})"
    return f"{{{key[1]}.{key[2]}}}"


def _is_pure_addition(parsed: ParsedFormula) -> bool:
    """判断公式是否为纯加法表达式。

    Args: parsed。
    """
    for node in ast.walk(parsed.tree):
        if isinstance(
            node, (ast.Call, ast.UnaryOp, ast.Compare, ast.BoolOp, ast.IfExp)
        ):
            return False
        if isinstance(node, ast.BinOp) and not isinstance(node.op, ast.Add):
            return False
    return True

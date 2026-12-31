"""提供公式库条目的增删改查、引用查询与预设恢复服务。

设计参考：docs/DATASET_DESIGN.md §5.11。
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors.base import FieldError
from lib.logging import get_logger
from platform_server.apps.dataset.builtin_formulas import BUILTIN_FORMULAS
from platform_server.apps.dataset.crud import formula_crud
from platform_server.apps.dataset.errors import (
    DatasetFormulaCodeTaken,
    DatasetFormulaInUse,
    DatasetFormulaInvalid,
    DatasetFormulaNotFound,
    DatasetFormulaPresetRule,
)
from platform_server.apps.dataset.formula import (
    FormulaError,
    FormulaLibrary,
    FxEntry,
    FxParam,
    validate_entry,
)
from platform_server.apps.dataset.models import DatasetFormula
from platform_server.apps.dataset.schemas import (
    FormulaCreateIn,
    FormulaDefOut,
    FormulaDefWithUsagesOut,
    FormulaParamIn,
    FormulaParamSpec,
    FormulaUpdateIn,
    FormulaUsageOut,
)
from platform_server.apps.dataset.services.formula_library import (
    entry_of,
    load_library,
    params_to_json,
)
from platform_server.apps.dataset.services.formula_usage import (
    dependent_codes,
    find_usages,
)
from platform_server.apps.dataset.services.integrity import flush_unique
from platform_server.apps.dataset.services.library_validation import (
    check_consumers,
)

_logger = get_logger("platform.dataset.library")

FORMULA_CODE_CONSTRAINT = "uq_dataset_formulas_code"  # 公式标识唯一约束名

MAX_NAMED_TABLES = 3  # 冲突提示中最多列出的台账数量

type ModelBindingLookup = Callable[[AsyncSession, str], Awaitable[bool]]


async def list_formulas(
    session: AsyncSession, *, keyword: str | None, category: str | None
) -> list[FormulaDefOut]:
    """按关键字和分类查询公式库列表。

    Args: session, keyword, category。
    """
    rows = await formula_crud.search(
        session, keyword=keyword, category=category
    )
    return [to_out(row) for row in rows]


async def get_formula(
    session: AsyncSession, formula_id: uuid.UUID
) -> FormulaDefOut:
    """查询单条库公式详情。

    Args: session, formula_id。
    """
    return to_out(await require_formula(session, formula_id))


async def list_usages(
    session: AsyncSession, formula_id: uuid.UUID
) -> list[FormulaUsageOut]:
    """查询引用指定库公式的台账列列表。

    Args: session, formula_id。
    """
    row = await require_formula(session, formula_id)
    return await find_usages(session, row.code)


async def create_formula(
    session: AsyncSession, *, payload: FormulaCreateIn
) -> FormulaDefOut:
    """创建新的库公式条目。

    Args: session, payload。
    """
    await formula_crud.lock_definitions(session, is_editing_library=True)
    library = await load_library(session)
    if library.get(payload.code) is not None:
        raise DatasetFormulaCodeTaken(f"公式标识已被占用：{payload.code}")
    entry = _entry_of_payload(payload)
    _validate(entry, library)
    row = DatasetFormula(
        code=entry.code,
        name=entry.name,
        category=entry.category,
        expression=entry.expression,
        params_json=params_to_json(entry.params),
        description=payload.description,
        is_builtin=False,
        is_enabled=payload.is_enabled,
    )
    formula_crud.add(session, row)
    await flush_unique(
        session,
        constraint=FORMULA_CODE_CONSTRAINT,
        taken=DatasetFormulaCodeTaken(f"公式标识已被占用：{payload.code}"),
    )
    _logger.info(
        "dataset_formula_created", "库公式已创建", formula_id=str(row.id)
    )
    return to_out(row, entry=entry)


async def update_formula(
    session: AsyncSession, *, formula_id: uuid.UUID, payload: FormulaUpdateIn
) -> FormulaDefWithUsagesOut:
    """更新指定库公式并返回最新定义及引用列表。

    Args: session, formula_id, payload。
    """
    await formula_crud.lock_definitions(session, is_editing_library=True)
    row = await require_formula(session, formula_id)
    current = entry_of(row)
    entry = _merged_entry(current, payload)
    library = await load_library(session)
    _validate(entry, library)
    dependents = dependent_codes(row.code, library)
    usages = await find_usages(
        session, row.code, library, dependents=dependents
    )
    if row.is_enabled and not entry.is_enabled:
        if usages:
            raise DatasetFormulaInUse(
                f"还有 {len(usages)} 个台账列在用这条公式（{_named(usages)}），"
                "停用会影响它们的数据录入、导入与重算。请先修改这些引用"
            )
        if dependents:
            raise DatasetFormulaInUse(
                f"库公式「{'、'.join(dependents)}」仍引用此公式，停用前请先修改引用"
            )
    if row.expression != entry.expression or current.params != entry.params:
        await check_consumers(session, entry, library, usages, dependents)
    _apply(row, entry, payload)
    await session.flush()
    _logger.info(
        "dataset_formula_updated",
        "库公式已更新",
        formula_id=str(row.id),
        usages=len(usages),
    )
    return FormulaDefWithUsagesOut(
        **_out_fields(row, entry=entry), usages=usages
    )


async def delete_formula(
    session: AsyncSession,
    *,
    formula_id: uuid.UUID,
    has_model_binding: ModelBindingLookup | None = None,
) -> None:
    """删除指定非预设且未被使用的库公式。

    Args: session, formula_id, has_model_binding。
    """
    await formula_crud.lock_definitions(session, is_editing_library=True)
    row = await require_formula(session, formula_id)
    if row.is_builtin:
        raise DatasetFormulaPresetRule(
            "预设公式不能删除。不想用就停用它——删掉之后没有恢复入口"
        )
    library = await load_library(session)
    dependents = dependent_codes(row.code, library)
    usages = await find_usages(
        session, row.code, library, dependents=dependents
    )
    _check_unreferenced(usages, dependents)
    if has_model_binding is not None and await has_model_binding(
        session, row.code
    ):
        raise DatasetFormulaInUse(
            "该公式仍被模型公式绑定引用，请先解除绑定后再删除"
        )
    await session.delete(row)
    await session.flush()
    _logger.info(
        "dataset_formula_deleted", "库公式已删除", formula_id=str(row.id)
    )


async def restore_formula(
    session: AsyncSession, *, formula_id: uuid.UUID
) -> FormulaDefOut:
    """将已修改的预设公式恢复为出厂定义（docs/DATASET_DESIGN.md §5.11）。

    Args: session, formula_id。
    """
    await formula_crud.lock_definitions(session, is_editing_library=True)
    row = await require_formula(session, formula_id)
    preset = builtin_of(row.code)
    if not row.is_builtin or preset is None:
        raise DatasetFormulaPresetRule("这不是预设公式，没有出厂口径可恢复")
    library = await load_library(session)
    dependents = dependent_codes(row.code, library)
    usages = await find_usages(
        session, row.code, library, dependents=dependents
    )
    restored_entry = replace(preset, is_enabled=row.is_enabled)
    await check_consumers(
        session,
        restored_entry,
        library,
        usages,
        dependents,
    )
    row.name = preset.name
    row.category = preset.category
    row.expression = preset.expression
    row.params_json = params_to_json(preset.params)
    row.description = preset.description or None
    await session.flush()
    _logger.info(
        "dataset_formula_restored", "预设公式已恢复", formula_id=str(row.id)
    )
    return to_out(row, entry=restored_entry)


def updated_message(
    payload: FormulaUpdateIn, updated: FormulaDefWithUsagesOut
) -> str:
    """生成库公式更新后的提示文案。

    Args: payload, updated。
    """
    is_semantic = bool(payload.model_fields_set & {"expression", "params"})
    if not updated.usages or not is_semantic:
        return "库公式已更新"
    return (
        f"库公式已更新。{len(updated.usages)} 个台账列跟着它走"
        "——新口径要重算之后才落到历史行上"
    )


async def require_formula(
    session: AsyncSession, formula_id: uuid.UUID
) -> DatasetFormula:
    """获取指定库公式记录，不存在时报错。

    Args: session, formula_id。
    """
    row = await formula_crud.get(session, formula_id)
    if row is None:
        raise DatasetFormulaNotFound("公式不存在")
    return row


def builtin_of(code: str) -> FxEntry | None:
    """按公式标识查找出厂预设条目。

    Args: code。
    """
    for entry in BUILTIN_FORMULAS:
        if entry.code == code:
            return entry
    return None


def to_out(
    row: DatasetFormula, *, entry: FxEntry | None = None
) -> FormulaDefOut:
    """将公式库记录转换为对外输出模型。

    Args: row, entry。
    """
    return FormulaDefOut(**_out_fields(row, entry=entry))


def _out_fields(
    row: DatasetFormula, *, entry: FxEntry | None = None
) -> dict[str, Any]:
    """构造公式库记录的对外输出字段映射。

    Args: row, entry。
    """
    resolved = entry_of(row) if entry is None else entry
    return {
        "id": row.id,
        "code": row.code,
        "name": row.name,
        "category": row.category,
        "expression": row.expression,
        "params": [
            FormulaParamSpec.model_validate(param) for param in resolved.params
        ],
        "description": row.description,
        "is_builtin": row.is_builtin,
        "is_enabled": row.is_enabled,
        "signature": resolved.signature(),
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _validate(entry: FxEntry, library: FormulaLibrary) -> None:
    """校验公式库条目合法性并转换错误。

    Args: entry, library。
    """
    try:
        validate_entry(entry, library)
    except FormulaError as error:
        reason = str(error)
        raise DatasetFormulaInvalid(
            reason,
            details=(
                FieldError(field="expression", code="invalid", message=reason),
            ),
        ) from error


def _entry_of_payload(payload: FormulaCreateIn) -> FxEntry:
    """将创建入参转换为公式条目对象。

    Args: payload。
    """
    return FxEntry(
        code=payload.code,
        name=payload.name,
        expression=payload.expression,
        params=tuple(_param_of(item) for item in payload.params),
        category=payload.category,
        description=payload.description or "",
        is_enabled=payload.is_enabled,
    )


def _merged_entry(current: FxEntry, payload: FormulaUpdateIn) -> FxEntry:
    """合并变更后的公式条目对象。

    Args: current, payload。
    """
    description = (
        (payload.description or "")
        if "description" in payload.model_fields_set
        else current.description
    )
    return FxEntry(
        code=current.code,
        name=current.name if payload.name is None else payload.name,
        expression=(
            current.expression
            if payload.expression is None
            else payload.expression
        ),
        params=(
            current.params
            if payload.params is None
            else tuple(_param_of(item) for item in payload.params)
        ),
        category=(
            current.category if payload.category is None else payload.category
        ),
        description=description,
        is_enabled=(
            current.is_enabled
            if payload.is_enabled is None
            else payload.is_enabled
        ),
    )


def _param_of(spec: FormulaParamIn) -> FxParam:
    """将形参入参转换为纯形参对象。

    Args: spec。
    """
    return FxParam(
        name=spec.name,
        kind=spec.kind,
        label=spec.label,
        hint=spec.hint,
        default=spec.default,
    )


def _apply(
    row: DatasetFormula, entry: FxEntry, payload: FormulaUpdateIn
) -> None:
    """将校验后的公式条目字段写回记录。

    Args: row, entry, payload。
    """
    row.name = entry.name
    row.category = entry.category
    row.expression = entry.expression
    row.params_json = params_to_json(entry.params)
    row.is_enabled = entry.is_enabled
    if "description" in payload.model_fields_set:
        row.description = payload.description


def _check_unreferenced(
    usages: list[FormulaUsageOut], dependents: list[str]
) -> None:
    """校验库公式是否仍被台账列或其他库公式引用。

    Args: usages, dependents。
    """
    parts: list[str] = []
    if usages:
        parts.append(f"{len(usages)} 个台账列在用它（{_named(usages)}）")
    if dependents:
        parts.append(f"库里的 {'、'.join(dependents)} 调用了它")
    if not parts:
        return
    raise DatasetFormulaInUse(
        f"删不了：{'；'.join(parts)}。请先把它们改成别的算法"
    )


def _named(usages: list[FormulaUsageOut]) -> str:
    """格式化冲突提示中的受影响台账名称列表。

    Args: usages。
    """
    names = sorted({item.table_name for item in usages})
    head = "、".join(names[:MAX_NAMED_TABLES])
    return head if len(names) <= MAX_NAMED_TABLES else f"{head}…"

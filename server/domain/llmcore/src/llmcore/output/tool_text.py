"""将工具返回值格式化为带有明确省略边界的紧凑文本。"""

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import cast

_MAX_DEPTH: int = 12  # 最大递归渲染深度
_MIN_TABLE_ROWS: int = 2  # 启用表格渲染的最小行数
_DEPTH_NOTE: str = "…（嵌套深度超限，内容已省略）"  # 深度超限提示
_SHORT_NOTICE: str = "…（已截断）"  # 简短截断提示
_VALUE_NOTICE: str = "…（完整值超出预算，已省略）"  # 字段值省略提示
_UNSAFE_INLINE: frozenset[str] = frozenset("|`\n\r<>[]*&\\")  # 块级字符集
_PRIORITY_FIELDS: frozenset[str] = frozenset(  # 优先展示的关键字段名
    {
        "total",
        "has_more",
        "next_page",
        "next_cursor",
        "warnings",
        "is_stale",
        "errors",
        "error",
        "success",
        "code",
        "message",
    }
)


@dataclass
class _TextBudget:
    """维护输出文本字符预算与省略统计。"""

    limit: int
    lines: list[str] = field(default_factory=list[str])
    used: int = 0
    omitted_items: int = 0
    omitted_fields: int = 0
    has_truncation: bool = False

    def append(self, text: str) -> bool:
        """在预算内追加一行文本并返回是否成功。Args: text。"""
        added = len(text) + bool(self.lines)
        if self.used + added > self.limit:
            self.has_truncation = True
            return False
        self.lines.append(text)
        self.used += added
        return True

    def render(self) -> str:
        """将已收集文本行拼接为最终字符串。"""
        return "\n".join(self.lines)

    def remaining(self) -> int:
        """返回当前剩余可用字符预算。"""
        return max(0, self.limit - self.used - bool(self.lines))


def format_tool_output(value: object, max_chars: int = 20000) -> str:
    """在字符预算内将工具返回值格式化为紧凑文本。Args: value, max_chars。"""
    if max_chars <= 0:
        return ""
    if isinstance(value, str):
        return _truncate_text(value, max_chars)
    budget = _render_document(value, max_chars)
    if not budget.has_truncation:
        return budget.render()
    notice = _build_notice(budget)
    reserved = len(notice) + 1
    while reserved < max_chars:
        budget = _render_document(value, max_chars - reserved)
        notice = _build_notice(budget)
        if len(notice) + 1 <= reserved:
            return "\n".join(part for part in (budget.render(), notice) if part)
        reserved = len(notice) + 1
    return _SHORT_NOTICE[:max_chars]


def _render_document(value: object, limit: int) -> _TextBudget:
    """按给定字符预算渲染完整值并返回预算对象。Args: value, limit。"""
    budget = _TextBudget(limit)
    _render_value(value, budget, 0)
    return budget


def _build_notice(budget: _TextBudget) -> str:
    """根据截断与省略统计生成截断提示文本。Args: budget。"""
    counts: list[str] = []
    if budget.omitted_items:
        counts.append(f"省略 {budget.omitted_items} 项")
    if budget.omitted_fields:
        counts.append(f"省略 {budget.omitted_fields} 个字段")
    detail = f"，{'、'.join(counts)}" if counts else ""
    return f"…（已截断{detail}；请缩小筛选范围，如有分页信息可继续获取。）"


def _render_value(value: object, budget: _TextBudget, depth: int) -> None:
    """按值类型与当前深度分发渲染逻辑。Args: value, budget, depth。"""
    if depth >= _MAX_DEPTH:
        budget.append(_DEPTH_NOTE)
        budget.has_truncation = True
    elif isinstance(value, Mapping):
        _render_mapping(cast(Mapping[object, object], value), budget, depth)
    elif _is_sequence(value):
        _render_sequence(cast(Sequence[object], value), budget, depth)
    else:
        _write_scalar("", value, budget)


def _render_mapping(
    values: Mapping[object, object], budget: _TextBudget, depth: int
) -> None:
    """按字段优先级渲染映射对象。Args: values, budget, depth。"""
    if not values:
        budget.append("{}")
        return
    for key, value in sorted(values.items(), key=_rank_field):
        label = f"{'  ' * depth}{_format_key(str(key))}:"
        if _is_mapping(value) and value:
            if budget.append(label):
                _render_value(value, budget, depth + 1)
            else:
                budget.omitted_fields += 1
        elif _is_sequence(value) and value:
            if budget.append(label):
                _render_value(value, budget, depth + 1)
            else:
                budget.omitted_items += len(cast(Sequence[object], value))
        else:
            _write_scalar(label, value, budget, _is_identity_field(str(key)))


def _rank_field(item: tuple[object, object]) -> tuple[int, int]:
    """计算映射字段的渲染排序键。Args: item。"""
    key, value = item
    is_priority = str(key).casefold() in _PRIORITY_FIELDS
    if is_priority:
        return (
            int(_is_sequence(value)),
            len(value) if isinstance(value, str) else 0,
        )
    if isinstance(value, Mapping):
        return (3, 0)
    if _is_sequence(value):
        return (5, 0)
    if isinstance(value, str):
        return (4 if "\n" in value else 2, len(value))
    return (2, 0)


def _write_scalar(
    label: str, value: object, budget: _TextBudget, is_identity: bool = False
) -> None:
    """写入标量或单行字段值。Args: label, value, budget, is_identity。"""
    if isinstance(value, str) and "\n" in value:
        _write_multiline(label, value, budget, is_identity)
        return
    text, has_truncation = _format_inline(value, budget.remaining(), 0)
    if not _is_inline_safe(text) and value:
        _write_multiline(label, text, budget, is_identity)
        return
    has_code = isinstance(value, str) and "_" in value
    prefix = f"{label} " if label else ""
    available = budget.remaining() - len(prefix) - int(has_code) * 2
    if is_identity and len(text) > available:
        _write_omitted_value(label, budget)
        return
    if available < len(_SHORT_NOTICE) and len(text) > available:
        budget.omitted_fields += 1
        budget.has_truncation = True
        return
    clipped = _truncate_text(text, available)
    budget.has_truncation |= has_truncation or clipped != text
    budget.append(prefix + (f"`{clipped}`" if has_code else clipped))


def _write_multiline(
    label: str, value: str, budget: _TextBudget, is_identity: bool = False
) -> None:
    """写入多行字段值。Args: label, value, budget, is_identity。"""
    runs = re.findall(r"`+", value)
    fence = "`" * max(3, max((len(run) + 1 for run in runs), default=3))
    prefix = f"{label}\n{fence}\n" if label else f"{fence}\n"
    suffix = f"\n{fence}"
    available = budget.remaining() - len(prefix) - len(suffix)
    if is_identity and len(value) > available:
        _write_omitted_value(label, budget)
        return
    if available < len(_SHORT_NOTICE):
        budget.has_truncation = True
        budget.omitted_fields += 1
        return
    clipped = _truncate_text(value, available)
    budget.has_truncation |= clipped != value
    budget.append(prefix + clipped + suffix)


def _render_sequence(
    values: Sequence[object], budget: _TextBudget, depth: int
) -> None:
    """将序列渲染为表格或条目列表。Args: values, budget, depth。"""
    if not values:
        budget.append("[]")
        return
    columns = _resolve_columns(values)
    if columns and not _append_table_header(columns, budget):
        budget.omitted_items += len(values)
        return
    for index, value in enumerate(values):
        if columns:
            if not _append_table_row(
                value, columns, budget, depth, is_first=index == 0
            ):
                budget.omitted_items += len(values) - index
                return
            continue
        if _is_mapping(value):
            if not _append_mapping_item(value, index, budget, depth):
                budget.omitted_items += len(values) - index
                return
            continue
        if not _append_scalar_item(value, budget, depth):
            budget.omitted_items += len(values) - index
            return


def _append_table_header(columns: tuple[str, ...], budget: _TextBudget) -> bool:
    """向预算追加表头与分隔行。Args: columns, budget。"""
    header = (
        "| "
        + " | ".join(f"`{key}`" if "_" in key else key for key in columns)
        + " |"
    )
    divider = "| " + " | ".join("---" for _ in columns) + " |"
    return budget.append(header + "\n" + divider)


def _append_mapping_item(
    value: object, index: int, budget: _TextBudget, depth: int
) -> bool:
    """向预算追加映射条目。Args: value, index, budget, depth。"""
    prefix = f"记录 {index + 1}:\n"
    available = budget.remaining() - len(prefix)
    if available <= 0:
        budget.has_truncation = True
        return False
    nested = _TextBudget(available)
    _render_value(value, nested, depth + 1)
    if not nested.lines or not budget.append(prefix + nested.render()):
        budget.has_truncation = True
        return False
    budget.has_truncation |= nested.has_truncation
    budget.omitted_items += nested.omitted_items
    budget.omitted_fields += nested.omitted_fields
    return True


def _append_scalar_item(value: object, budget: _TextBudget, depth: int) -> bool:
    """向预算追加标量条目。Args: value, budget, depth。"""
    remaining = budget.remaining()
    if remaining <= 0:
        budget.has_truncation = True
        return False
    inline_limit = remaining - 2
    text, has_truncation = _format_inline(
        value, max(0, inline_limit), depth + 1
    )
    if not _is_inline_safe(text):
        nested = _TextBudget(remaining)
        _write_scalar("", value, nested)
        if not nested.lines or not budget.append(nested.render()):
            budget.has_truncation = True
            return False
        budget.has_truncation |= nested.has_truncation
        return True
    if len(text) > inline_limit:
        if inline_limit < len(_SHORT_NOTICE):
            budget.has_truncation = True
            return False
        text = _truncate_text(text, inline_limit)
        has_truncation = True
    if not budget.append(f"- {text}"):
        return False
    budget.has_truncation |= has_truncation
    return True


def _append_table_row(
    value: object,
    columns: tuple[str, ...],
    budget: _TextBudget,
    depth: int,
    *,
    is_first: bool,
) -> bool:
    """追加表格行记录。Args: value, columns, budget, depth, is_first。"""
    remaining = budget.remaining()
    values = cast(Mapping[object, object], value)
    cells = [
        _table_cell_text(values[column], remaining, depth + 1)
        for column in columns
    ]
    row_text = "| " + " | ".join(text for text, _ in cells) + " |"
    has_truncation = any(clipped for _, clipped in cells)
    if len(row_text) > remaining and is_first:
        clipped_row = _fit_table_row(values, columns, cells, remaining)
        if clipped_row is None:
            budget.has_truncation = True
            return False
        row_text, has_truncation = clipped_row, True
    if not budget.append(row_text):
        return False
    budget.has_truncation |= has_truncation
    return True


def _table_cell_text(value: object, limit: int, depth: int) -> tuple[str, bool]:
    """格式化表格单元格文本并返回截断标志。Args: value, limit, depth。"""
    text, clipped = _format_inline(value, limit, depth)
    if isinstance(value, str):
        return f"`{text}`", clipped
    return text, clipped


def _fit_table_row(
    values: Mapping[object, object],
    columns: tuple[str, ...],
    cells: list[tuple[str, bool]],
    limit: int,
) -> str | None:
    """保留标识列并缩减超长首行单元格。Args: values, columns, cells, limit。"""
    texts = [text for text, _ in cells]
    excess = len("| " + " | ".join(texts) + " |") - limit
    min_cell = len(_SHORT_NOTICE) + 4
    clippable = [
        index
        for index, column in enumerate(columns)
        if isinstance(values[column], str)
        and not _is_identity_field(column)
        and len(texts[index]) > min_cell
    ]
    while excess > 0 and clippable:
        widest = max(
            clippable, key=lambda column_index: len(texts[column_index])
        )
        reducible = len(texts[widest]) - min_cell
        if reducible <= 0:
            break
        cut = min(excess, reducible)
        inner = _format_scalar(values[columns[widest]])
        target_inner = len(texts[widest]) - 2 - cut
        texts[widest] = f"`{_truncate_text(inner, target_inner)}`"
        excess -= cut
        clippable.remove(widest)
    if excess > 0:
        return None
    return "| " + " | ".join(texts) + " |"


def _resolve_columns(values: Sequence[object]) -> tuple[str, ...]:
    """判断序列是否可表格化并返回统一列名。Args: values。"""
    first = values[0]
    if len(values) < _MIN_TABLE_ROWS or not _is_mapping(first) or not first:
        return ()
    first_values = cast(Mapping[object, object], first)
    if not all(isinstance(key, str) for key in first_values):
        return ()
    columns = tuple(str(key) for key in first_values)
    if not all(_is_inline_safe(key) for key in columns):
        return ()
    keys = set(first_values)
    for value in values:
        if not isinstance(value, Mapping):
            return ()
        row = cast(Mapping[object, object], value)
        if set(row) != keys or not all(
            _is_table_cell(cell) for cell in row.values()
        ):
            return ()
    return columns


def _format_inline(value: object, limit: int, depth: int) -> tuple[str, bool]:
    """将值格式化为受预算约束的行内文本。Args: value, limit, depth。"""
    if depth >= _MAX_DEPTH:
        return _DEPTH_NOTE, True
    if isinstance(value, Mapping):
        values = cast(Mapping[object, object], value)
        parts = (
            (_format_key(str(key)) + "=", cell) for key, cell in values.items()
        )
        return _join_inline(parts, len(values), limit, depth, ("{", "}"))
    if _is_sequence(value):
        values = cast(Sequence[object], value)
        parts = (("", cell) for cell in values)
        return _join_inline(parts, len(values), limit, depth, ("[", "]"))
    return _format_scalar(value), False


def _join_inline(
    parts: Iterable[tuple[str, object]],
    count: int,
    limit: int,
    depth: int,
    brackets: tuple[str, str],
) -> tuple[str, bool]:
    """拼接行内项并控制预算。Args: parts, count, limit, depth, brackets。"""
    texts: list[str] = []
    has_truncation = False
    used = 2
    for index, (prefix, value) in enumerate(parts):
        nested_limit = max(0, limit - used - bool(texts) * 2)
        text, is_clipped = _format_inline(value, nested_limit, depth + 1)
        text = prefix + text
        if used + len(text) + bool(texts) * 2 > limit:
            texts.append(f"…（省略 {count - index} 项）")
            has_truncation = True
            break
        texts.append(text)
        used += len(text) + bool(index) * 2
        has_truncation |= is_clipped
    return brackets[0] + "; ".join(texts) + brackets[1], has_truncation


def _format_scalar(value: object) -> str:
    """将单个标量值转为文本表示。Args: value。"""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int | float | Decimal):
        return str(value)
    return json.dumps(str(value), ensure_ascii=False)


def _format_key(value: str) -> str:
    """格式化键名以确保行内显示安全可读。Args: value。"""
    encoded = json.dumps(value, ensure_ascii=False)[1:-1]
    if _is_inline_safe(encoded) and encoded.count("_") <= 1:
        return encoded
    runs = re.findall(r"`+", encoded)
    delimiter = "`" * max((len(run) + 1 for run in runs), default=1)
    return f"{delimiter}{encoded}{delimiter}"


def _is_inline_safe(value: str) -> bool:
    """判断文本是否不含需转块级显示的特殊字符。Args: value。"""
    return not _UNSAFE_INLINE.intersection(value)


def _is_table_cell(value: object) -> bool:
    """判断值是否可作为单行表格单元格显示。Args: value。"""
    return (
        not _is_mapping(value)
        and not _is_sequence(value)
        and _is_inline_safe(_format_scalar(value))
    )


def _is_identity_field(key: str) -> bool:
    """判断字段名是否属于需优先完整保留的标识字段。Args: key。"""
    normalized = key.casefold()
    return normalized in {
        "id",
        "ref",
        "cursor",
        "node_key",
    } or normalized.endswith(("_id", "_key", "_ref", "_cursor"))


def _write_omitted_value(label: str, budget: _TextBudget) -> None:
    """写入超预算字段省略提示并更新统计。Args: label, budget。"""
    budget.has_truncation = True
    budget.omitted_fields += 1
    budget.append(f"{label} {_VALUE_NOTICE}")


def _truncate_text(text: str, limit: int) -> str:
    """将文本截断至字符上限内并保留截断标记。Args: text, limit。"""
    if len(text) <= limit:
        return text
    if limit <= len(_SHORT_NOTICE):
        return _SHORT_NOTICE[: max(0, limit)]
    return text[: limit - len(_SHORT_NOTICE)] + _SHORT_NOTICE


def _is_sequence(value: object) -> bool:
    """判断对象是否为非字符串与字节串序列。Args: value。"""
    return isinstance(value, Sequence) and not isinstance(value, str | bytes)


def _is_mapping(value: object) -> bool:
    """判断对象是否为映射类型。Args: value。"""
    return isinstance(value, Mapping)

"""提供交互式公式校验中的循环依赖检测。"""

from collections.abc import Sequence
from typing import Any, cast

from platform_server.apps.dataset.formula import FormulaDeps, topo_order
from platform_server.apps.dataset.models import DatasetColumn


def check_no_cycle(
    columns: Sequence[DatasetColumn],
    *,
    key: str | None,
    deps: FormulaDeps,
) -> None:
    """校验候选公式是否会引发同表依赖成环。

    Args: columns, key, deps。
    """
    if key is None:
        return
    formula_keys = {
        column.key for column in columns if column.source == "formula"
    }
    formula_keys.add(key)
    edges = {
        column.key: _stored_edges(column, formula_keys)
        for column in columns
        if column.source == "formula" and column.key != key
    }
    edges[key] = _candidate_edges(deps, key, formula_keys)
    topo_order(edges, set(edges))


def _candidate_edges(
    deps: FormulaDeps, key: str, formula_keys: set[str]
) -> set[str]:
    """提取候选公式的同表依赖边。

    Args: deps, key, formula_keys。
    """
    return (
        set(deps.same_row)
        | {
            ref.key
            for ref in deps.window
            if ref.table_code is None
            and ref.key in formula_keys
            and ref.key != key
        }
        | {
            ref.key
            for ref in deps.whole
            if ref.table_code is None and ref.key in formula_keys
        }
    )


def _stored_edges(column: DatasetColumn, formula_keys: set[str]) -> set[str]:
    """提取已保存列的同表依赖边。

    Args: column, formula_keys。
    """
    blob = column.formula_deps or {}
    edges = set(_strings(blob.get("same_row")))
    for entry in _entries(blob.get("window")):
        target = entry.get("key")
        if (
            isinstance(target, str)
            and target in formula_keys
            and target != column.key
        ):
            edges.add(target)
    for entry in _entries(blob.get("whole")):
        target = entry.get("key")
        if isinstance(target, str) and target in formula_keys:
            edges.add(target)
    return edges


def _strings(value: Any) -> list[str]:
    """过滤出列表中的字符串元素。

    Args: value。
    """
    if not isinstance(value, list):
        return []
    return [
        item for item in cast("list[object]", value) if isinstance(item, str)
    ]


def _entries(value: Any) -> list[dict[str, Any]]:
    """过滤出列表中的映射对象元素。

    Args: value。
    """
    if not isinstance(value, list):
        return []
    return [
        cast("dict[str, Any]", item)
        for item in cast("list[object]", value)
        if isinstance(item, dict)
    ]

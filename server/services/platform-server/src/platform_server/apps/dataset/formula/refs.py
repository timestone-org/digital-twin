"""公式解析产物定义，包含各类引用、依赖集合与已解析公式。"""

import ast
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from platform_server.apps.dataset.formula.tokens import split_external
from platform_server.apps.dataset.formula.windows import WindowSpec

# 时间窗规格缓存键（函数名、字面量、步长）
WindowSpecKey = tuple[str, str, object]


@dataclass(frozen=True)
class PrevRef:
    """向前引用指定步数的同列记录。"""

    key: str
    steps: int = 1


@dataclass(frozen=True)
class ExternalRef:
    """跨台账引用目标表的指定列。"""

    table_code: str
    key: str


@dataclass(frozen=True)
class WindowRef:
    """时间窗聚合引用定义。"""

    func: str
    key: str
    spec: WindowSpec

    @property
    def table_code(self) -> str | None:
        """返回跨表引用的表编码，本表引用时返回空值。"""
        return _table_code_of(self.key)

    @property
    def column_key(self) -> str:
        """返回去除表前缀后的列标识。"""
        return _column_key_of(self.key)


@dataclass(frozen=True)
class ModelRef:
    """模型预测调用引用定义，仅记录模型标识。"""

    code: str


@dataclass(frozen=True)
class WholeRef:
    """整列聚合引用定义。"""

    func: str
    key: str

    @property
    def table_code(self) -> str | None:
        """返回跨表引用的表编码，本表引用时返回空值。"""
        return _table_code_of(self.key)

    @property
    def column_key(self) -> str:
        """返回去除表前缀后的列标识。"""
        return _column_key_of(self.key)


@dataclass
class FormulaDeps:
    """单条公式的全部依赖集合。"""

    same_row: set[str] = field(default_factory=set[str])
    prev: set[PrevRef] = field(default_factory=set[PrevRef])
    window: set[WindowRef] = field(default_factory=set[WindowRef])
    whole: set[WholeRef] = field(default_factory=set[WholeRef])
    external: set[ExternalRef] = field(default_factory=set[ExternalRef])
    model: set[ModelRef] = field(default_factory=set[ModelRef])  # 模型调用引用

    def to_json(self) -> dict[str, Any]:
        """序列化为持久化依赖结构。"""
        return {
            "same_row": sorted(self.same_row),
            "prev": sorted(
                ({"key": item.key, "steps": item.steps} for item in self.prev),
                key=lambda entry: (entry["key"], entry["steps"]),
            ),
            "window": sorted(
                (
                    {
                        "func": item.func,
                        "key": item.key,
                        "window": item.spec.literal,
                    }
                    for item in self.window
                ),
                key=lambda entry: (
                    entry["func"],
                    entry["key"],
                    entry["window"],
                ),
            ),
            "whole": sorted(
                ({"func": item.func, "key": item.key} for item in self.whole),
                key=lambda entry: (entry["func"], entry["key"]),
            ),
            "external": sorted(
                (
                    {"table": item.table_code, "key": item.key}
                    for item in self.external
                ),
                key=lambda entry: (entry["table"], entry["key"]),
            ),
            "model": sorted(item.code for item in self.model),
            "referenced_keys": sorted(self.referenced_keys),
        }

    @property
    def referenced_keys(self) -> set[str]:
        """返回本表内被引用的列标识集合，不含跨表引用。"""
        keys = set(self.same_row)
        keys |= {item.key for item in self.prev}
        keys |= {
            item.column_key
            for item in (*self.window, *self.whole)
            if item.table_code is None
        }
        return keys

    @property
    def external_columns(self) -> set[ExternalRef]:
        """返回公式涉及的全部跨表列引用集合。"""
        columns = set(self.external)
        for aggregate in (*self.window, *self.whole):
            table_code = aggregate.table_code
            if table_code is not None:
                columns.add(ExternalRef(table_code, aggregate.column_key))
        return columns

    @property
    def external_table_codes(self) -> set[str]:
        """返回公式引用的外部台账编码集合。"""
        return {column.table_code for column in self.external_columns}


@dataclass(frozen=True)
class ParsedFormula:
    """公式解析结果，包含语法树、占位映射、依赖与引用到的库公式。"""

    source: str
    tree: ast.Expression
    placeholders: dict[str, str]  # 占位符到引用原文的映射
    external_placeholders: dict[str, ExternalRef]  # 占位符到跨表引用的映射
    deps: FormulaDeps
    used_fx: frozenset[str] = frozenset()  # 展开涉及的库公式标识集合
    # 已解析时间窗规格缓存
    window_specs: Mapping[WindowSpecKey, WindowSpec] = field(
        default_factory=dict[WindowSpecKey, WindowSpec]
    )


def _table_code_of(key: str) -> str | None:
    """提取引用原文中的表编码，本表引用时返回空值。

    Args: key。
    """
    found = split_external(key)
    return None if found is None else found[0]


def _column_key_of(key: str) -> str:
    """提取引用原文中去除表前缀后的列标识。

    Args: key。
    """
    found = split_external(key)
    return key if found is None else found[1]

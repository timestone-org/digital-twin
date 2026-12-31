"""定义公式库的值对象、形参约束与只读快照容器。"""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Self

FX_CODE_RE = re.compile(r"^[^\s@{}()\[\],:.'\"]{1,64}$")  # 库公式标识格式
PARAM_COLUMN = "column"  # 列引用形参种类
PARAM_VALUE = "value"  # 表达式值形参种类
FX_PARAM_KINDS = (PARAM_COLUMN, PARAM_VALUE)  # 合法形参种类
MAX_FX_DEPTH = 8  # 最大嵌套展开层数
MAX_FX_EXPANSIONS = 200  # 单条公式最大展开次数


@dataclass(frozen=True)
class FxParam:
    """表示公式库条目的单个形参定义。"""

    name: str
    kind: str = PARAM_COLUMN
    label: str = ""
    hint: str = ""
    default: Any = None

    @property
    def display(self) -> str:
        """返回用于展示与报错的形参名称。"""
        return self.label or self.name


@dataclass(frozen=True)
class FxEntry:
    """表示公式库中的一条具名公式定义。"""

    code: str
    name: str
    expression: str
    params: tuple[FxParam, ...] = ()
    category: str = "custom"
    description: str = ""
    is_enabled: bool = True

    @property
    def arity(self) -> int:
        """返回公式所需的实参个数。"""
        return len(self.params)

    def signature(self) -> str:
        """返回公式的调用签名文本。"""
        return f"@{self.code}({', '.join(item.name for item in self.params)})"


@dataclass(frozen=True)
class FormulaLibrary:
    """表示公式解析期间使用的只读公式库快照。"""

    entries: Mapping[str, FxEntry] = field(default_factory=dict[str, FxEntry])

    @classmethod
    def of(cls, entries: "list[FxEntry] | tuple[FxEntry, ...]") -> Self:
        """按标识构建公式库快照。Args: entries。"""
        return cls(entries={item.code: item for item in entries})

    def get(self, code: str) -> FxEntry | None:
        """按标识查询条目，包含已停用条目。Args: code。"""
        return self.entries.get(code)

    def enabled_entries(self) -> list[FxEntry]:
        """返回按标识排序的启用条目列表。"""
        return sorted(
            (item for item in self.entries.values() if item.is_enabled),
            key=lambda item: item.code,
        )

    def __bool__(self) -> bool:
        """判断公式库是否包含至少一条条目。"""
        return bool(self.entries)


EMPTY_LIBRARY = FormulaLibrary()  # 空公式库快照

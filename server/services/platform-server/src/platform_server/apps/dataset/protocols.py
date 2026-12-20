"""定义台账领域的闭合字面量集合及其校验转换函数。"""

from typing import Literal, get_args

# 台账采集模式
CollectMode = Literal["aggregate", "manual"]

# 合法采集模式集合
COLLECT_MODES: tuple[str, ...] = tuple(sorted(get_args(CollectMode)))

# 台账列数据来源
ColumnSource = Literal["formula", "manual", "point"]

# 合法列数据来源集合
COLUMN_SOURCES: tuple[str, ...] = tuple(sorted(get_args(ColumnSource)))

# 台账列数据类型
ColumnType = Literal["bool", "number", "string"]

# 合法列数据类型集合
COLUMN_TYPES: tuple[str, ...] = tuple(sorted(get_args(ColumnType)))

# 点位历史聚合口径
AggFunc = Literal["avg", "count", "delta", "first", "last", "max", "min", "sum"]

# 合法聚合口径集合
AGG_FUNCS: tuple[str, ...] = tuple(sorted(get_args(AggFunc)))

# 台账记录来源
RecordSource = Literal["collect", "import", "manual"]

# 合法记录来源集合
RECORD_SOURCES: tuple[str, ...] = tuple(sorted(get_args(RecordSource)))

# 历史回填任务状态
BackfillStatus = Literal["cancelled", "done", "failed", "running"]

# 公式重算任务状态
RecomputeStatus = Literal["done", "failed", "running"]


def sql_values(values: tuple[str, ...]) -> str:
    """将取值集合格式化为 SQL 字面量列表。

    Args: values。
    """
    return ", ".join(f"'{value}'" for value in values)


class UnknownLiteral(ValueError):
    """表示取值不在允许的闭合集合内。"""


def as_collect_mode(value: str) -> CollectMode:
    """将字符串校验并转换为采集模式字面量。

    Args: value。
    """
    for known in ("aggregate", "manual"):
        if value == known:
            return known
    raise UnknownLiteral(f"未知采集模式：{value!r}")


def as_column_source(value: str) -> ColumnSource:
    """将字符串校验并转换为列来源字面量。

    Args: value。
    """
    for known in ("formula", "manual", "point"):
        if value == known:
            return known
    raise UnknownLiteral(f"未知列来源：{value!r}")


def as_column_type(value: str) -> ColumnType:
    """将字符串校验并转换为列类型字面量。

    Args: value。
    """
    for known in ("bool", "number", "string"):
        if value == known:
            return known
    raise UnknownLiteral(f"未知列类型：{value!r}")


def as_agg_func(value: str) -> AggFunc:
    """将字符串校验并转换为聚合口径字面量。

    Args: value。
    """
    for known in (
        "avg",
        "count",
        "delta",
        "first",
        "last",
        "max",
        "min",
        "sum",
    ):
        if value == known:
            return known
    raise UnknownLiteral(f"未知聚合口径：{value!r}")


def as_record_source(value: str) -> RecordSource:
    """将字符串校验并转换为记录来源字面量。

    Args: value。
    """
    for known in ("collect", "import", "manual"):
        if value == known:
            return known
    raise UnknownLiteral(f"未知行来源：{value!r}")

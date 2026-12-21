"""定义大屏绑定来源与计算运算符集合。

详见 docs/DASHBOARD_DESIGN.md §4.1。
"""

from typing import Literal, get_args

SourceKind = Literal["archive", "computed", "dataset", "opcua", "static"]

# 绑定来源枚举集合
SOURCE_KINDS: tuple[str, ...] = tuple(sorted(get_args(SourceKind)))

REALTIME_SOURCE_KIND: SourceKind = "opcua"  # 实时推送来源类型
DATASET_SOURCE_KIND: SourceKind = "dataset"  # 数据台账来源类型

ComputeOp = Literal["avg", "diff", "max", "min", "product", "ratio", "sum"]

# 计算运算符枚举集合
COMPUTE_OPS: tuple[str, ...] = tuple(sorted(get_args(ComputeOp)))


def sql_values(values: tuple[str, ...]) -> str:
    """将取值集合转换为 SQL 字面量列表。

    Args: values。
    """
    return ", ".join(f"'{value}'" for value in values)

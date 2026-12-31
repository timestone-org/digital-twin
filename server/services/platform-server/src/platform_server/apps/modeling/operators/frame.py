"""定义特征帧数据结构及纯函数操作工具。"""

from dataclasses import dataclass, replace
from datetime import datetime
from typing import Literal

import numpy as np

from platform_server.apps.modeling.operators.base import OperatorError

# 特征列角色
ROLE_FEATURE = "feature"
# 目标列角色
ROLE_TARGET = "target"
# 忽略列角色
ROLE_IGNORED = "ignored"
# 列角色集合
COLUMN_ROLES: tuple[str, ...] = (ROLE_FEATURE, ROLE_TARGET, ROLE_IGNORED)

DTYPE_NUMBER = "number"  # 数值列类型
DTYPE_BOOLEAN = "bool"  # 布尔列类型
DTYPE_STRING = "string"  # 字符串列类型
# 支持的列类型集合
DTYPES: tuple[str, ...] = (DTYPE_NUMBER, DTYPE_BOOLEAN, DTYPE_STRING)

SPLIT_TIME_ORDER = "time_order"  # 时序切分方式
SPLIT_RANDOM = "random"  # 随机切分方式
# 支持的切分方式
SPLIT_METHODS: tuple[str, ...] = (SPLIT_TIME_ORDER, SPLIT_RANDOM)
_MIN_SPLIT_ROWS = 2  # 允许切分的最少行数

type CellValue = float | bool | str | None


@dataclass(frozen=True)
class FrameColumn:
    """描述特征帧中的单个列定义。"""

    key: str
    name: str
    dtype: str
    role: str = ROLE_FEATURE
    unit: str = ""
    coerce_failed: int = 0
    probability_classes: tuple[float, ...] = ()


@dataclass(frozen=True)
class DataPeriod:
    """输入一行数据代表的固定时长或业务日历周期。"""

    kind: Literal["fixed", "calendar"]
    interval_ms: int | None = None
    calendar_unit: Literal["day", "month"] | None = None
    timezone: str | None = None


@dataclass(frozen=True)
class Provenance:
    """记录特征帧的数据来源与时间范围。"""

    table_codes: tuple[str, ...] = ()
    since: datetime | None = None
    until: datetime | None = None
    is_truncated: bool = False
    observed_until: datetime | None = None
    data_period: DataPeriod | None = None


@dataclass(frozen=True)
class EvaluationIdentity:
    """监督打分样本的目标与留出时间索引凭据。"""

    target_key: str
    target_unit: str
    task: str
    sample_digest: str


@dataclass(frozen=True)
class Frame:
    """表示带列定义与可选时间索引的等宽数据帧。"""

    columns: tuple[FrameColumn, ...]
    rows: tuple[tuple[CellValue, ...], ...]
    index: tuple[int, ...] | None = None
    index_name: str = "ts"
    provenance: Provenance = Provenance()
    evaluation_identity: EvaluationIdentity | None = None

    @property
    def row_count(self) -> int:
        """返回数据帧的行数。"""
        return len(self.rows)

    @property
    def keys(self) -> tuple[str, ...]:
        """返回与行内取值同序的列名元组。"""
        return tuple(column.key for column in self.columns)

    def position_of(self, key: str) -> int:
        """返回指定列在行内的下标位置。Args: key。"""
        for position, column in enumerate(self.columns):
            if column.key == key:
                return position
        raise OperatorError(f"上游数据里没有列「{key}」")

    def column_of(self, key: str) -> FrameColumn:
        """获取指定列的定义。Args: key。"""
        return self.columns[self.position_of(key)]

    def values_of(self, key: str) -> list[CellValue]:
        """获取指定列的全部取值。Args: key。"""
        position = self.position_of(key)
        return [row[position] for row in self.rows]

    def keys_by_role(self, role: str) -> tuple[str, ...]:
        """返回指定角色的全部列名。Args: role。"""
        return tuple(
            column.key for column in self.columns if column.role == role
        )


def frame_input(inputs: dict[str, object], port: str) -> "Frame":
    """从输入字典中提取指定端口的数据帧。Args: inputs, port。"""
    frame = inputs.get(port)
    if not isinstance(frame, Frame):  # pragma: no cover - 引擎已按端口装配
        raise OperatorError(f"输入端口 {port} 上没有数据")
    return frame


def numbers_of(frame: Frame, key: str) -> list[float | None]:
    """提取指定数值列的取值列表。Args: frame, key。"""
    column = frame.column_of(key)
    if column.dtype != DTYPE_NUMBER:
        raise OperatorError(f"列「{key}」不是数值列，这一步只能处理数值列")
    return [_as_number(value) for value in frame.values_of(key)]


def numeric_keys(frame: Frame) -> tuple[str, ...]:
    """返回数据帧中全部数值列的列名。Args: frame。"""
    return tuple(
        column.key for column in frame.columns if column.dtype == DTYPE_NUMBER
    )


def matrix_of(frame: Frame, keys: tuple[str, ...]) -> list[list[float]]:
    """按指定列构建不含缺失值的稠密数值矩阵。Args: frame, keys。"""
    columns = [numbers_of(frame, key) for key in keys]
    rows: list[list[float]] = []
    for position in range(frame.row_count):
        row: list[float] = []
        for key, values in zip(keys, columns, strict=True):
            value = values[position]
            if value is None:
                raise OperatorError(
                    f"第 {position + 1} 行的列「{key}」是空值，"
                    "请先加一个填缺失的步骤"
                )
            row.append(value)
        rows.append(row)
    return rows


def with_column_values(
    frame: Frame, key: str, values: list[CellValue]
) -> Frame:
    """替换指定列的取值并返回新数据帧。Args: frame, key, values。"""
    position = frame.position_of(key)
    if len(values) != frame.row_count:
        raise OperatorError(f"列「{key}」的新值行数与帧不一致")
    rows = tuple(
        (*row[:position], values[index], *row[position + 1 :])
        for index, row in enumerate(frame.rows)
    )
    return replace(frame, rows=rows)


def with_column_cast(
    frame: Frame, key: str, values: list[CellValue], dtype: str
) -> Frame:
    """替换指定列的取值并更新其类型与角色。Args: frame, key, values, dtype。"""
    position = frame.position_of(key)
    if len(values) != frame.row_count:
        raise OperatorError(f"列「{key}」的新值行数与帧不一致")
    columns = tuple(
        (
            replace(column, dtype=dtype, role=_cast_role(column, dtype))
            if index == position
            else column
        )
        for index, column in enumerate(frame.columns)
    )
    rows = tuple(
        (*row[:position], values[index], *row[position + 1 :])
        for index, row in enumerate(frame.rows)
    )
    return replace(frame, columns=columns, rows=rows)


def null_ratio_of(frame: Frame, key: str) -> float:
    """计算指定列的空值比例。Args: frame, key。"""
    if not frame.rows:
        return 0.0
    values = frame.values_of(key)
    return sum(1 for value in values if value is None) / len(values)


def with_roles(frame: Frame, *, target_key: str) -> Frame:
    """按目标列和列类型更新全部列角色。Args: frame, target_key。"""
    frame.position_of(target_key)
    columns = tuple(
        replace(column, role=_role_of(column, target_key))
        for column in frame.columns
    )
    return replace(frame, columns=columns)


def select_rows(frame: Frame, indices: list[int]) -> Frame:
    """按行下标提取数据帧子集。Args: frame, indices。"""
    rows = tuple(frame.rows[index] for index in indices)
    index = (
        None
        if frame.index is None
        else tuple(frame.index[position] for position in indices)
    )
    return replace(frame, rows=rows, index=index)


def empty_keys(frame: Frame) -> tuple[str, ...]:
    """返回全部取值为空的列名元组。Args: frame。"""
    if not frame.rows:
        return ()
    return tuple(
        column.key
        for position, column in enumerate(frame.columns)
        if all(row[position] is None for row in frame.rows)
    )


def without_columns(frame: Frame, keys: tuple[str, ...]) -> Frame:
    """移除指定列并返回新数据帧。Args: frame, keys。"""
    dropped = {frame.position_of(key) for key in keys}
    if not dropped:
        return frame
    columns = tuple(
        column
        for position, column in enumerate(frame.columns)
        if position not in dropped
    )
    rows = tuple(
        tuple(
            value
            for position, value in enumerate(row)
            if position not in dropped
        )
        for row in frame.rows
    )
    return replace(frame, columns=columns, rows=rows)


def split_row_indices(
    row_count: int, *, method: str, test_ratio: float, random_state: int
) -> tuple[list[int], list[int]]:
    """按指定方式划分训练集与测试集行下标。

    Args: row_count, method, test_ratio, random_state。
    """
    if row_count < _MIN_SPLIT_ROWS:
        raise OperatorError("数据不足两行，切不出训练集与测试集")
    test_size = int(row_count * test_ratio)
    test_size = max(1, min(test_size, row_count - 1))
    if method == SPLIT_RANDOM:
        generator = np.random.default_rng(random_state)
        order = [int(item) for item in generator.permutation(row_count)]
    elif method == SPLIT_TIME_ORDER:
        order = list(range(row_count))
    else:
        raise OperatorError(f"未知的切分方式「{method}」")
    return order[: row_count - test_size], order[row_count - test_size :]


def _role_of(column: FrameColumn, target_key: str) -> str:
    """根据列定义与目标列名确定列角色。Args: column, target_key。"""
    if column.key == target_key:
        return ROLE_TARGET
    return ROLE_FEATURE if column.dtype == DTYPE_NUMBER else ROLE_IGNORED


def _cast_role(column: FrameColumn, dtype: str) -> str:
    """根据原列信息与新类型确定列角色。Args: column, dtype。"""
    if column.role == ROLE_TARGET:
        return ROLE_TARGET
    return ROLE_FEATURE if dtype == DTYPE_NUMBER else ROLE_IGNORED


def _as_number(value: CellValue) -> float | None:
    """将单个单元格值转换为浮点数或空值。Args: value。"""
    if value is None:
        return None
    if isinstance(value, bool):
        return float(value)
    if isinstance(value, str):
        raise OperatorError("数值列里混进了文本，取数那一步没有归一类型")
    return float(value)

"""提供时间窗聚合所需的行索引与窗口切片能力。"""

from bisect import bisect_left, bisect_right
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime

from platform_server.apps.dataset.formula.errors import FormulaError
from platform_server.apps.dataset.formula.snapshot import RowSnapshot
from platform_server.apps.dataset.formula.values import to_number


def window_number(raw: object) -> float | None:
    """读取窗口聚合口径下的数值，空值或非法值返回空值。

    Args: raw。
    """
    if raw is None:
        return None
    try:
        return to_number(raw, where="窗口聚合")
    except FormulaError:
        return None


@dataclass
class ColumnIndex:
    """单列在行序列上的聚合索引。"""

    rows: Sequence[RowSnapshot]
    seen: int = 0
    present_at: list[int] = field(default_factory=list[int])
    numeric_at: list[int] = field(default_factory=list[int])
    numbers: list[float] = field(default_factory=list[float])

    def catch_up(self, key: str) -> None:
        """同步行序列中新增行的列索引数据。

        Args: key。
        """
        for position in range(self.seen, len(self.rows)):
            raw = self.rows[position].get(key)
            if raw is None:
                continue
            self.present_at.append(position)
            number = window_number(raw)
            if number is not None:
                self.numeric_at.append(position)
                self.numbers.append(number)
        self.seen = len(self.rows)

    def rewind(self, keep: int) -> None:
        """回退索引至指定的行序列长度。

        Args: keep。
        """
        numeric = bisect_left(self.numeric_at, keep)
        del self.present_at[bisect_left(self.present_at, keep) :]
        del self.numeric_at[numeric:]
        del self.numbers[numeric:]
        self.seen = keep


@dataclass(frozen=True)
class WindowSlice:
    """单列在指定行下标区间上的窗口切片，支持附加当前行。"""

    column: ColumnIndex
    start: int
    end: int
    key: str
    extra: RowSnapshot | None = None
    excluded: int | None = None

    def count(self) -> int:
        """统计窗口内有值的记录数。"""
        inside = bisect_left(self.column.present_at, self.end) - bisect_left(
            self.column.present_at, self.start
        )
        excluded = self._inside_exclusion()
        if (
            excluded is not None
            and self.column.rows[excluded].get(self.key) is not None
        ):
            inside -= 1
        return inside + (0 if self._extra_raw() is None else 1)

    def first(self) -> object:
        """返回窗口内首个有值记录的原始值。"""
        positions = self.column.present_at
        at = bisect_left(positions, self.start)
        if at < len(positions) and positions[at] == self.excluded:
            at += 1
        if at < len(positions):
            position = self.column.present_at[at]
            if position < self.end:
                return self.column.rows[position].get(self.key)
        return self._extra_raw()

    def last(self) -> object:
        """返回窗口内最后一个有值记录的原始值。"""
        extra = self._extra_raw()
        if extra is not None:
            return extra
        positions = self.column.present_at
        at = bisect_left(positions, self.end) - 1
        if at >= 0 and positions[at] == self.excluded:
            at -= 1
        if at >= 0 and positions[at] >= self.start:
            return self.column.rows[self.column.present_at[at]].get(self.key)
        return None

    def numbers(self) -> list[float]:
        """返回窗口内按行序排列的有效数值列表。"""
        low = bisect_left(self.column.numeric_at, self.start)
        high = bisect_left(self.column.numeric_at, self.end)
        series = self.column.numbers[low:high]
        excluded = self._inside_exclusion()
        if excluded is not None:
            at = bisect_left(self.column.numeric_at, excluded, low, high)
            if at < high and self.column.numeric_at[at] == excluded:
                series.pop(at - low)
        extra = window_number(self._extra_raw())
        if extra is not None:
            series.append(extra)
        return series

    def _inside_exclusion(self) -> int | None:
        """若需排除的旧行快照位于当前窗口内，返回其下标。"""
        excluded = self.excluded
        return (
            excluded
            if excluded is not None and self.start <= excluded < self.end
            else None
        )

    def _extra_raw(self) -> object:
        """返回附加当前行在该列上的原始值。"""
        return None if self.extra is None else self.extra.get(self.key)


@dataclass
class WindowIndex:
    """维护单趟求值共享的各行序列列索引。"""

    columns: dict[tuple[int, str], ColumnIndex] = field(
        default_factory=dict[tuple[int, str], ColumnIndex]
    )

    def column(self, rows: Sequence[RowSnapshot], key: str) -> ColumnIndex:
        """获取并同步指定行序列与列对应的索引。

        Args: rows, key。
        """
        slot = (id(rows), key)
        entry = self.columns.get(slot)
        if entry is None or entry.rows is not rows or entry.seen > len(rows):
            entry = ColumnIndex(rows=rows)
            self.columns[slot] = entry
        entry.catch_up(key)
        return entry

    def rewind(self, rows: Sequence[RowSnapshot], keep: int) -> None:
        """回退指定行序列的临时尾部索引。

        Args: rows, keep。
        """
        for column in self.columns.values():
            if column.rows is rows and column.seen > keep:
                column.rewind(keep)


def ts_bounds(
    rows: Sequence[RowSnapshot],
    lower: datetime,
    upper: datetime,
    *,
    is_closed: bool,
) -> tuple[int, int]:
    """计算升序行序列中落入时间区间的起止下标。

    Args: rows, lower, upper, is_closed。
    """
    locate = bisect_left if is_closed else bisect_right
    start = locate(rows, lower, key=_row_ts)
    return start, bisect_right(rows, upper, key=_row_ts)


def _row_ts(row: RowSnapshot) -> datetime:
    """提取行快照的时间戳。

    Args: row。
    """
    return row.ts

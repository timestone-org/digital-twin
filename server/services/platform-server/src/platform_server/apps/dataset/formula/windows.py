"""提供时间窗字面量解析与窗口下界计算（docs/DATASET_DESIGN.md §5.6）。"""

import calendar
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, tzinfo

from platform_server.apps.dataset.formula.errors import FormulaError

# 时间窗字面量匹配模式
_WINDOW_RE = re.compile(
    r"^\s*(\d+)\s*(mo|[smhdwy]|秒|分钟|分|小时|时|天|日|周|月|年)\s*$",
    re.IGNORECASE,
)
_UNIT_ALIASES = {  # 时间单位别名映射
    "s": "s",
    "秒": "s",
    "m": "m",
    "分": "m",
    "分钟": "m",
    "h": "h",
    "时": "h",
    "小时": "h",
    "d": "d",
    "天": "d",
    "日": "d",
    "w": "w",
    "周": "w",
    "mo": "mo",
    "月": "mo",
    "y": "y",
    "年": "y",
}
# 固定时间单位对应的秒数
_FIXED_UNIT_SECONDS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}
_UNIT_LABELS = {  # 时间单位展示标签
    "s": "秒",
    "m": "分钟",
    "h": "小时",
    "d": "天",
    "w": "周",
    "mo": "个月",
    "y": "年",
}
CALENDAR_UNITS = ("mo", "y")  # 按日历计算的时间单位
MAX_WINDOW_YEARS = 10  # 最大时间窗年数
_UNIT_MAX_AMOUNT = {  # 各单位最大允许数量
    "s": MAX_WINDOW_YEARS * 365 * 86400,
    "m": MAX_WINDOW_YEARS * 365 * 1440,
    "h": MAX_WINDOW_YEARS * 365 * 24,
    "d": MAX_WINDOW_YEARS * 365,
    "w": MAX_WINDOW_YEARS * 52,
    "mo": MAX_WINDOW_YEARS * 12,
    "y": MAX_WINDOW_YEARS,
}
_MONTHS_PER_YEAR = 12  # 每年月数


@dataclass(frozen=True)
class WindowSpec:
    """规范化的时间窗规格定义。"""

    amount: int
    unit: str
    step_s: int | None = None

    @property
    def literal(self) -> str:
        """返回规范化的时间窗字面量。"""
        literal = "today" if self.is_today else f"{self.amount}{self.unit}"
        return literal if self.step_s is None else f"{literal}@{self.step_s}s"

    @property
    def label(self) -> str:
        """返回面向展示的时间窗文本标签。"""
        if self.is_today:
            return "当日"
        return f"{self.amount} {_UNIT_LABELS[self.unit]}"

    @property
    def is_today(self) -> bool:
        """判断是否为当日自然日窗口。"""
        return self.unit == "today"

    @property
    def is_calendar(self) -> bool:
        """判断是否按日历单位回推。"""
        return self.unit in CALENDAR_UNITS


def parse_window(literal: str) -> WindowSpec:
    """解析时间窗字面量为规范规格。

    Args: literal。
    """
    if literal.strip().lower() == "today":
        return WindowSpec(amount=1, unit="today")
    found = _WINDOW_RE.match(literal or "")
    if found is None:
        raise FormulaError(
            f"时间窗 '{literal}' 非法，应形如 '30s' / '15m' / '1h' / '7d' / "
            "'1w' / '3mo' / '1y' / 'today'（也可写中文：'3月' / '1年'）"
        )
    amount = int(found.group(1))
    if amount <= 0:
        raise FormulaError("时间窗必须大于 0")
    raw_unit = found.group(2)
    unit = _UNIT_ALIASES[raw_unit.lower() if raw_unit.isascii() else raw_unit]
    if amount > _UNIT_MAX_AMOUNT[unit]:
        raise FormulaError(
            f"时间窗 '{literal}' 超过上限（最长 {MAX_WINDOW_YEARS} 年）"
        )
    return WindowSpec(amount=amount, unit=unit)


def parse_complete_window(literal: str, step_s: object) -> WindowSpec:
    """校验并解析完整自然日窗口及固定采样步长。

    Args: literal, step_s。
    """
    spec = parse_window(literal)
    if not spec.is_today:
        raise FormulaError("SUM_COMPLETE_OVER 的时间范围必须是 'today'")
    if (
        isinstance(step_s, bool)
        or not isinstance(step_s, int)
        or not 1 <= step_s <= _FIXED_UNIT_SECONDS["d"]
    ):
        raise FormulaError(
            "SUM_COMPLETE_OVER 的步长必须是 1..86400 秒整数字面量"
        )
    return WindowSpec(amount=1, unit="today", step_s=step_s)


def window_lower_bound(ts: datetime, spec: WindowSpec, tz: tzinfo) -> datetime:
    """根据锚点时刻、窗口规格与业务时区计算窗口下界。

    Args: ts, spec, tz（业务时区）。
    """
    if spec.is_today:
        anchor = ts if ts.tzinfo is not None else ts.replace(tzinfo=UTC)
        return (
            anchor.astimezone(tz)
            .replace(hour=0, minute=0, second=0, microsecond=0, fold=0)
            .astimezone(anchor.tzinfo)
        )
    if not spec.is_calendar:
        seconds = spec.amount * _FIXED_UNIT_SECONDS[spec.unit]
        return ts - timedelta(seconds=seconds)
    anchor = ts if ts.tzinfo is not None else ts.replace(tzinfo=UTC)
    months = spec.amount * (_MONTHS_PER_YEAR if spec.unit == "y" else 1)
    return _minus_months(anchor.astimezone(tz), months).astimezone(
        anchor.tzinfo
    )


def _minus_months(ts: datetime, months: int) -> datetime:
    """按日历向前推移指定月数，目标月日数不足时取月末。

    Args: ts, months。
    """
    total = ts.year * _MONTHS_PER_YEAR + (ts.month - 1) - months
    year, month_index = divmod(total, _MONTHS_PER_YEAR)
    month = month_index + 1
    day = min(ts.day, calendar.monthrange(year, month)[1])
    return ts.replace(year=year, month=month, day=day)

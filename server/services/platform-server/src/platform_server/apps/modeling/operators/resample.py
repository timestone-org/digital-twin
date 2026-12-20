"""提供按指定时间间隔对齐与汇总原始记录的重采样算子。"""

from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    CellValue,
    DataPeriod,
    Frame,
    FrameColumn,
    frame_input,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    Item,
    ReportBlock,
    RowCounts,
    TimeAxis,
    axis_block,
    bins_block,
    rows_block,
)
from platform_server.apps.modeling.operators.resample_grid import (
    Bucket,
    buckets_of,
)
from platform_server.apps.modeling.operators.steps import (
    Stage,
    axis_span,
    column_bins,
    funnel_of,
    moment_text,
    ratio_of,
    spread_of,
)

_BUCKET_MS: dict[str, int] = {  # 支持的时间桶宽度（毫秒）
    "1m": 60_000,
    "5m": 300_000,
    "15m": 900_000,
    "30m": 1_800_000,
    "1h": 3_600_000,
    "6h": 21_600_000,
    "1d": 86_400_000,
}
type BucketWidth = Literal["1m", "5m", "15m", "30m", "1h", "6h", "1d"]

# 支持的聚合函数标识
type AggFunc = Literal[
    "avg", "count", "delta", "first", "last", "max", "min", "sum"
]
AGG_FUNCS: tuple[str, ...] = (  # 支持的聚合函数元组
    "avg",
    "count",
    "delta",
    "first",
    "last",
    "max",
    "min",
    "sum",
)

PORT = "frame"  # 输出端口名
_SINGLE_ROW = 1.0  # 单行桶参考线阈值
BUCKET_SIZE_KEY = "每桶行数"  # 每桶行数分布图列名
NOTE_NO_ROWS = "一行都没进来，切不出桶"  # 无输入行提示文本


class ResampleConfig(OperatorConfig):
    """时间重采样算子配置。"""

    bucket: BucketWidth = Field(
        default="1h",
        title="聚合间隔",
        description="1m=一分钟；5m=五分钟；15m=十五分钟；30m=半小时；1h=一小时；"
        "6h=六小时；1d=一天",
    )
    agg: AggFunc = Field(
        default="avg",
        title="默认聚合方式",
        description=(
            "avg=平均；count=非空个数；delta=末值减初值；first=首值；"
            "last=末值；max=最大；min=最小；sum=求和"
        ),
    )
    column_aggregations: dict[Annotated[str, Field(min_length=1)], AggFunc] = (
        Field(
            default_factory=dict,
            max_length=256,
            title="分列聚合方式",
            description=(
                "avg=平均；count=非空个数；delta=末值减初值；first=首值；"
                "last=末值；max=最大；min=最小；sum=求和"
            ),
            json_schema_extra={
                "x-dt-widget": "column-aggregations",
                "default": {},
            },
        )
    )
    missing_policy: Literal["ignore", "propagate"] = Field(
        default="ignore",
        title="区间内缺失值处理",
        description="ignore=只用非空值汇总；propagate=该列该桶保持空值，避免把部分能耗当全天总量",
    )
    should_keep_complete_buckets: bool = Field(
        default=False,
        title="仅保留完整时间区间",
        description="只保留查询窗口完整覆盖的桶，排除首尾半天；取数触顶或没有窗口时停止",
    )


@register_operator
class Resample(OperatorBase):
    """按时间桶对齐并聚合原始记录。"""

    CODE = "resample"  # 算子编码
    NAME = "时间重采样"  # 算子显示名称
    DESCRIPTION = "按指定时间间隔汇总原始记录"  # 算子说明
    CATEGORY = "preprocess"  # 算子分类
    ICON = "calendar"  # 算子图标名
    CONFIG_MODEL = ResampleConfig  # 算子配置模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    CHANGES_ROW_COUNT = True  # 声明可能改变行数
    ENABLED_IN_SERVING = False  # 不参与在线推理阶段

    def __init__(self, config: OperatorConfig) -> None:
        """初始化时间重采样算子状态。Args: config。"""
        super().__init__(config)
        self._folding: _Folding | None = None

    @property
    def _config(self) -> ResampleConfig:
        """返回类型收窄后的重采样配置。"""
        if not isinstance(self.config, ResampleConfig):  # pragma: no cover  # 注册表保证配置类型匹配  # noqa: E501  # fmt: skip
            raise OperatorError("时间重采样拿到了不匹配的参数")
        return self.config

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按时间桶对齐并汇总输入数据帧。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        if frame.index is None:
            raise OperatorError(
                "这份数据没有时间索引，重采样无从下手——"
                "请把取数那一步的行来源改成带时刻的那一档"
            )
        width = _BUCKET_MS[self._config.bucket]
        timezone = self.business_timezone
        zone = (
            ZoneInfo(timezone)
            if timezone is not None and timezone != "UTC"
            else None
        )
        buckets = buckets_of(
            frame.index, width, offset_minutes=self.tz_offset_minutes, zone=zone
        )
        _check_aggregations(frame, self._config)
        buckets = _complete_buckets(frame, buckets, self._config)
        folded = _merged(frame, buckets, self._config, zone)
        self._folding = _Folding(
            row_count=frame.row_count,
            starts=tuple(bucket.bounds.start for bucket in buckets),
            sizes=tuple(len(bucket.positions) for bucket in buckets),
            business_timezone=zone.key if zone else None,
            span_count=_bucket_count(buckets, width, zone),
        )
        return {"frame": folded}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成时间重采样压缩比、占用率与每桶行数报告块。"""
        folding = self._folding
        if folding is None:
            return ()
        width = _BUCKET_MS[self._config.bucket]
        return (
            _rows_block(folding),
            _axis_block(folding, width, self.tz_offset_minutes),
            _sizes_block(folding),
        )


@dataclass(frozen=True)
class _Folding:
    """重采样桶折叠过程统计摘要。"""

    #: 输入总行数
    row_count: int
    #: 各非空桶起始时刻
    starts: tuple[int, ...]
    #: 各桶包含的行数
    sizes: tuple[int, ...]
    business_timezone: str | None
    span_count: int | None

    @property
    def excluded_rows(self) -> int:
        """返回被排除的不完整桶行数。"""
        return self.row_count - sum(self.sizes)


def _rows_block(folding: _Folding) -> ReportBlock:
    """生成重采样行数压缩比报告块。Args: folding。"""
    after = len(folding.starts)
    return rows_block(
        BlockAt(zone="step", title="压缩比", port=PORT, tier=TIER_SCALAR),
        RowCounts(
            before=folding.row_count,
            after=after,
            dropped=folding.excluded_rows,
            ratio_actual=ratio_of(after, folding.row_count),
        ),
        funnel=funnel_of(_bucket_stages(folding)),
    )


def _bucket_stages(folding: _Folding) -> tuple[Stage, ...]:
    """构建重采样漏斗阶段序列。Args: folding。"""
    occupied = len(folding.starts)
    span = folding.span_count
    note = "" if occupied else NOTE_NO_ROWS
    if occupied and span is None:
        note = "业务时区发生跳变，未按固定宽度推算空桶"
    return (
        Stage("输入行", folding.row_count, "行"),
        *(
            (Stage("排除不完整桶后", sum(folding.sizes), "行"),)
            if folding.excluded_rows
            else ()
        ),
        Stage("时段内的桶", span, "个", note),
        Stage("有数据的桶", occupied, "个"),
        Stage("空桶", None if span is None else span - occupied, "个", note),
    )


def _bucket_count(
    buckets: list[Bucket], width: int, zone: ZoneInfo | None
) -> int | None:
    """计算首尾时间桶之间覆盖的总桶数。Args: buckets, width, zone。"""
    if not buckets:
        return None
    first, last = buckets[0].bounds, buckets[-1].bounds
    if zone is not None and width > _BUCKET_MS["1h"]:
        return (last.label - first.label) // width + 1
    span = (last.start - first.start) // width + 1
    if zone is not None and (
        span < len(buckets)
        or (last.start - first.start) % width
        or any(
            bucket.bounds.end - bucket.bounds.start != width
            for bucket in buckets
        )
    ):
        return None
    return span


def _axis_block(
    folding: _Folding, width: int, tz_offset_minutes: int
) -> ReportBlock:
    """生成桶占用与断档时间轴报告块。

    Args: folding, width, tz_offset_minutes。
    """
    starts = folding.starts
    span = axis_span(starts)
    return axis_block(
        BlockAt(
            zone="charts",
            title=(
                f"桶占用与断档（按 {folding.business_timezone} 对齐，轴用 UTC）"
                if folding.business_timezone
                else "桶占用与断档"
            ),
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        TimeAxis(
            bucket_ms=width,
            tz_offset_minutes=(
                0 if folding.business_timezone else tz_offset_minutes
            ),
            actual_since=moment_text(starts[0]) if starts else None,
            actual_until=moment_text(starts[-1]) if starts else None,
            occupancy=span.occupancy,
            gaps=span.gaps,
        ),
    )


def _sizes_block(folding: _Folding) -> ReportBlock:
    """生成每桶行数分布报告块。Args: folding。"""
    singles = sum(1 for size in folding.sizes if size == 1)
    marks: tuple[Item, ...] = (
        ()
        if singles == 0
        else (
            {
                "at": _SINGLE_ROW,
                "label": f"单行桶 {singles} 个",
                "intent": "warning",
            },
        )
    )
    spread = spread_of([float(size) for size in folding.sizes])
    return bins_block(
        BlockAt(
            zone="charts",
            title="每桶行数",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=False,
        ),
        [column_bins(BUCKET_SIZE_KEY, spread, marks=marks)],
    )


def _merged(
    frame: Frame,
    buckets: list[Bucket],
    config: ResampleConfig,
    zone: ZoneInfo | None,
) -> Frame:
    """按桶聚合生成重采样后的数据帧。Args: frame, buckets, config, zone。"""
    methods: list[AggFunc] = [
        _column_method(column, config) for column in frame.columns
    ]
    rows = tuple(
        tuple(
            _column_value(
                column,
                [frame.rows[at][position] for at in bucket.positions],
                methods[position],
                config.missing_policy,
            )
            for position, column in enumerate(frame.columns)
        )
        for bucket in buckets
    )
    columns = tuple(
        (
            replace(column, dtype=DTYPE_NUMBER, unit="")
            if method == "count"
            else column
        )
        for column, method in zip(frame.columns, methods, strict=True)
    )
    return replace(
        frame,
        columns=columns,
        rows=rows,
        index=tuple(bucket.bounds.start for bucket in buckets),
        provenance=replace(
            frame.provenance,
            data_period=_bucket_period(config.bucket, zone, buckets),
        ),
    )


def _bucket_period(
    bucket: BucketWidth, zone: ZoneInfo | None, buckets: list[Bucket]
) -> DataPeriod | None:
    """计算重采样后数据帧的周期元数据。Args: bucket, zone, buckets。"""
    if zone is not None and bucket == "1d":
        return DataPeriod(
            kind="calendar", calendar_unit="day", timezone=zone.key
        )
    width = _BUCKET_MS[bucket]
    if any(item.bounds.end - item.bounds.start != width for item in buckets):
        return None
    return DataPeriod(kind="fixed", interval_ms=width)


def _check_aggregations(frame: Frame, config: ResampleConfig) -> None:
    """校验显式配置的列聚合方法有效。Args: frame, config。"""
    for key, method in config.column_aggregations.items():
        column = frame.column_of(key)
        if column.dtype != DTYPE_NUMBER and method not in (
            "first",
            "last",
            "count",
        ):
            raise OperatorError(
                f"列「{key}」不是数值列，只能取首值、末值或计数"
            )


def _column_method(column: FrameColumn, config: ResampleConfig) -> AggFunc:
    """解析指定列使用的聚合函数标识。Args: column, config。"""
    return config.column_aggregations.get(
        column.key, config.agg if column.dtype == DTYPE_NUMBER else "last"
    )


def _column_value(
    column: FrameColumn,
    values: list[CellValue],
    method: AggFunc,
    missing_policy: str,
) -> CellValue:
    """按聚合方式与缺失策略计算单列单桶结果值。

    Args: column, values, method, missing_policy。
    """
    if missing_policy == "propagate" and any(value is None for value in values):
        return None
    if method == "count":
        return float(sum(value is not None for value in values))
    if column.dtype != DTYPE_NUMBER and method == "first":
        return next((value for value in values if value is not None), None)
    return _aggregated(column, values, method)


def _complete_buckets(
    frame: Frame, buckets: list[Bucket], config: ResampleConfig
) -> list[Bucket]:
    """按查询窗口过滤仅保留完整的时间桶。Args: frame, buckets, config。"""
    if not config.should_keep_complete_buckets:
        return buckets
    source = frame.provenance
    if source.is_truncated:
        raise OperatorError(
            "取数达到行数上限，无法确认完整时间桶；请缩小取数窗口或提高行数上限"
        )
    if source.since is None or source.until is None:
        raise OperatorError("完整时间桶需要明确的取数起止窗口")
    since = source.since.timestamp() * 1000
    until = (
        min(source.until, source.observed_until or source.until).timestamp()
        * 1000
    )
    return [
        bucket
        for bucket in buckets
        if since <= bucket.bounds.start and bucket.bounds.end <= until
    ]


def _aggregated(
    column: FrameColumn, values: list[CellValue], agg: AggFunc
) -> CellValue:
    """将单桶单列的值序列聚合为单个结果。Args: column, values, agg。"""
    if column.dtype != DTYPE_NUMBER:
        return _last_present(values)
    numbers = [
        float(value)
        for value in values
        if isinstance(value, (int | float)) and not isinstance(value, bool)
    ]
    if agg == "count":
        return float(len(numbers))
    if not numbers:
        return None
    return _folded(numbers, agg)


_FOLDERS: dict[str, Callable[[list[float]], float]] = {  # 数值聚合函数映射
    "avg": lambda values: sum(values) / len(values),
    "sum": sum,
    "min": min,
    "max": max,
    "first": lambda values: values[0],
    "last": lambda values: values[-1],
    "delta": lambda values: values[-1] - values[0],
}


def _folded(numbers: list[float], agg: AggFunc) -> float:
    """对单桶数值列表执行指定聚合函数。Args: numbers, agg。"""
    return _FOLDERS[agg](numbers)


def _last_present(values: list[CellValue]) -> CellValue:
    """返回序列中最后一个非空值。Args: values。"""
    for value in reversed(values):
        if value is not None:
            return value
    return None

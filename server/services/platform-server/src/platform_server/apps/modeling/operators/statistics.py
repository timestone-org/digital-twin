"""描述统计、成对相关分析与固定边界分箱。"""

import bisect
import math
from dataclasses import replace
from typing import Literal, Self

from pydantic import Field, model_validator

from platform_server.apps.modeling.operators.base import (
    ColumnsByPort,
    OperatorConfig,
    OperatorError,
    column_field,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    DTYPE_STRING,
    ROLE_IGNORED,
    CellValue,
    Frame,
    FrameColumn,
    frame_input,
    numbers_of,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    MAX_FIT_COLUMNS,
    MAX_LOADINGS,
    NOTE_HINT,
    TIER_LARGE,
    TIER_SMALL,
    BlockAt,
    ColumnChange,
    ModelStructure,
    ReportBlock,
    RowCounts,
    Scale,
    annotated,
    breakdown_block,
    columns_block,
    fits_block,
    rows_block,
    structure_block,
)
from platform_server.apps.modeling.operators.tabular import (
    FrameOperator,
    appended,
    finite,
)

DESCRIBE_KEYS = (  # 描述统计输出列名
    "column",
    "count",
    "missing",
    "mean",
    "std",
    "min",
    "p25",
    "median",
    "p75",
    "max",
)
# 相关分析输出列名
CORRELATION_KEYS = ("left_column", "right_column", "correlation", "pairs")
MAX_CORRELATION_COLUMNS = 32  # 相关分析最多允许列数
MIN_MATRIX_COLUMNS = 2  # 生成相关矩阵所需最少列数
DEFAULT_BOUNDARIES = (0.0, 10.0, 100.0)  # 默认分箱边界


class DescribeStatsConfig(OperatorConfig):
    """描述统计列与标准差口径。"""

    columns: list[str] = column_field(
        title="统计数值列",
        description="留空选择全部非目标数值列；每列输出一行统计结果",
        default_factory=list[str],
    )
    ddof: Literal["sample", "population"] = Field(
        default="sample",
        title="标准差口径",
        description="sample=样本标准差；population=总体标准差",
    )


@register_operator
class DescribeStats(FrameOperator):
    """逐列计算常用描述统计量并输出汇总表。"""

    CODE = "describe_stats"  # 算子标识
    NAME = "描述统计"  # 算子名称
    # 算子描述
    DESCRIPTION = (
        "逐列给出有效数、缺失数、均值、标准差和四分位；无有效观测的统计值为空"
    )
    CATEGORY = "evaluate"  # 算子分类
    ICON = "table"  # 算子图标
    CONFIG_MODEL = DescribeStatsConfig  # 配置模型
    CHANGES_ROW_COUNT = True  # 标记是否改变行数

    def transform(self, inputs: dict[str, object]) -> Frame:
        """生成逐列描述统计结果帧。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        config = DescribeStatsConfig.model_validate(self.config.model_dump())
        keys = self.numeric_columns(
            frame, config.columns, should_allow_target=True
        )
        columns = tuple(
            FrameColumn(
                key=key,
                name=key,
                dtype=DTYPE_STRING if key == "column" else DTYPE_NUMBER,
                role=ROLE_IGNORED if key == "column" else "feature",
            )
            for key in DESCRIBE_KEYS
        )
        rows = tuple(
            _describe(key, numbers_of(frame, key), config.ddof) for key in keys
        )
        return replace(frame, columns=columns, rows=rows, index=None)

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明描述统计输出列清单。Args: config, inputs。"""
        del config, inputs
        return {"frame": DESCRIBE_KEYS}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成描述统计规模、输出列与统计汇总表报告。"""
        frames = self.io_frames()
        if frames is None:
            return ()
        before, after = frames
        config = DescribeStatsConfig.model_validate(self.config.model_dump())
        rows = annotated(
            rows_block(
                BlockAt(zone="step", title="描述统计规模", port="frame"),
                RowCounts(
                    before=before.row_count, after=after.row_count, dropped=0
                ),
            ),
            NOTE_HINT,
            [f"对 {before.row_count} 行数据统计了 {after.row_count} 个数值列"],
        )
        cols = columns_block(
            BlockAt(zone="step", title="输出列", port="frame"),
            ColumnChange(
                added=tuple(
                    key for key in after.keys if key not in before.keys
                ),
                removed=tuple(
                    key for key in before.keys if key not in after.keys
                ),
                kept=len(after.columns),
                reason=self.DESCRIPTION,
            ),
        )
        table = fits_block(
            BlockAt(
                zone="table",
                title="数值列描述统计表",
                port="frame",
                tier=TIER_SMALL,
            ),
            method=config.ddof,
            train_rows=before.row_count,
            total_rows=before.row_count,
            by_column=_describe_fit_rows(after),
        )
        return (rows, cols, table)


def _describe(
    key: str, values: list[float | None], ddof: str
) -> tuple[CellValue, ...]:
    """计算单列的描述统计行数据。Args: key, values, ddof。"""
    present = sorted(value for value in values if value is not None)
    count = len(present)
    if not present:
        return (
            key,
            0.0,
            float(len(values)),
            *(None for _ in DESCRIBE_KEYS[3:]),
        )
    mean = finite(math.fsum(value / count for value in present))
    scale = max(abs(value) for value in present)
    normalized = (
        [value / scale for value in present] if scale else [0.0] * count
    )
    center = math.fsum(normalized) / count
    divisor = count - (1 if ddof == "sample" else 0)
    std = (
        finite(
            math.sqrt(
                math.fsum((value - center) ** 2 for value in normalized)
                / divisor
            )
            * scale
        )
        if divisor > 0
        else None
    )
    return (
        key,
        float(count),
        float(len(values) - count),
        mean,
        std,
        present[0],
        _quantile(present, 0.25),
        _quantile(present, 0.5),
        _quantile(present, 0.75),
        present[-1],
    )


def _quantile(values: list[float], ratio: float) -> float | None:
    """计算已排序数值序列的分位数。Args: values, ratio。"""
    position = (len(values) - 1) * ratio
    left = int(position)
    weight = position - left
    right = min(left + 1, len(values) - 1)
    return finite(values[left] * (1 - weight) + values[right] * weight)


class CorrelationConfig(OperatorConfig):
    """成对删除缺失后的相关分析参数。"""

    columns: list[str] = column_field(
        title="相关分析数值列",
        description="最多 32 列；留空选全部非目标数值列",
        default_factory=list[str],
    )
    method: Literal["pearson", "spearman"] = Field(
        default="pearson",
        title="相关系数",
        description="pearson=线性相关；spearman=秩相关",
    )
    min_pairs: int = Field(
        default=3,
        ge=2,
        le=200_000,
        title="最少有效配对",
        description="每对列独立排除缺失；不足数量或常量列的相关系数留空",
    )


@register_operator
class Correlation(FrameOperator):
    """计算数值列间的成对相关系数与有效样本量。"""

    CODE = "correlation"  # 算子标识
    NAME = "相关分析"  # 算子名称
    # 算子描述
    DESCRIPTION = "输出每对列的相关系数及真实有效样本量；相关不代表因果关系"
    CATEGORY = "evaluate"  # 算子分类
    ICON = "table"  # 算子图标
    CONFIG_MODEL = CorrelationConfig  # 配置模型
    CHANGES_ROW_COUNT = True  # 标记是否改变行数

    def transform(self, inputs: dict[str, object]) -> Frame:
        """生成成对相关分析结果帧。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        config = CorrelationConfig.model_validate(self.config.model_dump())
        keys = self.numeric_columns(
            frame, config.columns, should_allow_target=True
        )
        if len(keys) > MAX_CORRELATION_COLUMNS:
            raise OperatorError("相关分析最多选择 32 列，请缩小列范围")
        columns = tuple(
            FrameColumn(
                key=key,
                name=key,
                dtype=DTYPE_STRING if key.endswith("column") else DTYPE_NUMBER,
                role=ROLE_IGNORED if key.endswith("column") else "feature",
            )
            for key in CORRELATION_KEYS
        )
        values = {key: numbers_of(frame, key) for key in keys}
        rows = tuple(
            _correlation_pair(first, second, values, config)
            for seat, first in enumerate(keys)
            for second in keys[seat:]
        )
        return replace(frame, columns=columns, rows=rows, index=None)

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明相关分析输出列清单。Args: config, inputs。"""
        del config, inputs
        return {"frame": CORRELATION_KEYS}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成相关分析规模、矩阵与强相关排行报告。"""
        frames = self.io_frames()
        if frames is None:
            return ()
        before, after = frames
        rows = annotated(
            rows_block(
                BlockAt(zone="step", title="相关分析规模", port="frame"),
                RowCounts(
                    before=before.row_count, after=after.row_count, dropped=0
                ),
            ),
            NOTE_HINT,
            [
                f"基于 {before.row_count} 行观测生成 "
                f"{after.row_count} 组成对相关结果"
            ],
        )
        cols = columns_block(
            BlockAt(zone="step", title="输出列", port="frame"),
            ColumnChange(
                added=tuple(
                    key for key in after.keys if key not in before.keys
                ),
                removed=tuple(
                    key for key in before.keys if key not in after.keys
                ),
                kept=len(after.columns),
                reason=self.DESCRIPTION,
            ),
        )
        blocks: list[ReportBlock] = [rows, cols]
        matrix_block = _correlation_matrix_block(after)
        if matrix_block is not None:
            blocks.append(matrix_block)
        top_block = _correlation_top_block(after)
        if top_block is not None:
            blocks.append(top_block)
        return tuple(blocks)


def _correlation_pair(
    left: str,
    right: str,
    values: dict[str, list[float | None]],
    config: CorrelationConfig,
) -> tuple[CellValue, ...]:
    """计算一对列的相关系数与有效配对数。Args: left, right, values, config。"""
    pairs = [
        (first, second)
        for first, second in zip(values[left], values[right], strict=True)
        if first is not None and second is not None
    ]
    if len(pairs) < config.min_pairs:
        return (left, right, None, float(len(pairs)))
    first = [pair[0] for pair in pairs]
    second = [pair[1] for pair in pairs]
    if config.method == "spearman":
        first, second = _ranks(first), _ranks(second)
    return (left, right, _pearson(first, second), float(len(pairs)))


def _ranks(values: list[float]) -> list[float]:
    """计算数值序列的平均秩次。Args: values。"""
    ranks = [0.0] * len(values)
    ordered = sorted(range(len(values)), key=lambda seat: values[seat])
    cursor = 0
    while cursor < len(ordered):
        end = cursor + 1
        while (
            end < len(ordered)
            and values[ordered[end]] == values[ordered[cursor]]
        ):
            end += 1
        for position in range(cursor, end):
            ranks[ordered[position]] = (cursor + 1 + end) / 2
        cursor = end
    return ranks


def _centered(values: list[float]) -> list[float]:
    """对数值序列做尺度归一与去均值处理。Args: values。"""
    scale = max(abs(value) for value in values)
    normalized = (
        [value / scale for value in values] if scale else [0.0] * len(values)
    )
    mean = math.fsum(normalized) / len(values)
    return [value - mean for value in normalized]


def _pearson(first: list[float], second: list[float]) -> float | None:
    """计算两组数值的皮尔逊相关系数。Args: first, second。"""
    left, right = _centered(first), _centered(second)
    divisor = math.sqrt(
        math.fsum(value * value for value in left)
        * math.fsum(value * value for value in right)
    )
    if divisor == 0:
        return None
    result = (
        math.fsum(a * b for a, b in zip(left, right, strict=True)) / divisor
    )
    return finite(max(-1.0, min(1.0, result)))


class BinningConfig(OperatorConfig):
    """由显式固定边界确定的分箱参数。"""

    columns: list[str] = column_field(
        title="分箱数值列",
        description="留空选择全部非目标数值列",
        default_factory=list[str],
    )
    boundaries: list[float] = Field(
        default_factory=lambda: list(DEFAULT_BOUNDARIES),
        min_length=1,
        max_length=100,
        title="递增分界点",
        description="严格递增；箱号从 0 开始，两端自动包含全部更小或更大值",
        json_schema_extra={"default": list(DEFAULT_BOUNDARIES)},
    )
    is_right_closed: bool = Field(
        default=True,
        title="分界点归入左侧箱",
        description="开启时边界值归入左侧箱，关闭时归入右侧箱",
    )
    suffix: str = Field(
        default="_bin", min_length=1, max_length=32, title="输出列名后缀"
    )

    @model_validator(mode="after")
    def ordered_boundaries(self) -> Self:
        """校验分界点严格递增且无重复。"""
        if any(
            right <= left
            for left, right in zip(
                self.boundaries, self.boundaries[1:], strict=False
            )
        ):
            raise ValueError("分界点必须严格递增且不能重复")
        return self


@register_operator
class Binning(FrameOperator):
    """按显式固定边界将数值列映射为箱号特征。"""

    CODE = "binning"  # 算子标识
    NAME = "固定边界分箱"  # 算子名称
    # 算子描述
    DESCRIPTION = "使用显式边界生成数值箱号，不从测试数据学习阈值；空值保持为空"
    CATEGORY = "feature"  # 算子分类
    ICON = "ruler"  # 算子图标
    CONFIG_MODEL = BinningConfig  # 配置模型
    ENABLED_IN_SERVING = True  # 是否在推理链路启用

    def transform(self, inputs: dict[str, object]) -> Frame:
        """生成并追加分箱特征列。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        config = BinningConfig.model_validate(self.config.model_dump())
        keys = self.numeric_columns(frame, config.columns)
        locate = (
            bisect.bisect_left
            if config.is_right_closed
            else bisect.bisect_right
        )
        columns = [
            FrameColumn(
                key=f"{key}{config.suffix}",
                name=f"{frame.column_of(key).name}（箱号）",
                dtype=DTYPE_NUMBER,
            )
            for key in keys
        ]
        values = [
            [
                (
                    None
                    if value is None
                    else float(locate(config.boundaries, value))
                )
                for value in numbers_of(frame, key)
            ]
            for key in keys
        ]
        return appended(frame, columns, values)

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明分箱算子输出列清单。Args: config, inputs。"""
        parsed = BinningConfig.model_validate(config.model_dump())
        source = inputs.get("frame")
        return {
            "frame": (
                None
                if source is None or not parsed.columns
                else (
                    *source,
                    *(f"{key}{parsed.suffix}" for key in parsed.columns),
                )
            )
        }


def _describe_fit_rows(after: Frame) -> list[dict[str, object]]:
    """将描述统计结果帧转换为表格展示行。Args: after。"""
    rows: list[dict[str, object]] = []
    for row in after.rows[:MAX_FIT_COLUMNS]:
        key = str(row[0]) if row[0] is not None else ""
        count = float(row[1]) if isinstance(row[1], (int, float)) else 0.0
        missing = float(row[2]) if isinstance(row[2], (int, float)) else 0.0
        total = count + missing
        params: dict[str, object] = {
            "fit_rows": int(count),
            "null_ratio_before": (
                0.0 if total <= 0 else round(missing / total, 4)
            ),
            "mean": row[3],
            "sd": row[4],
            "low": row[5],
            "q1": row[6],
            "before_p50": row[7],
            "q3": row[8],
            "high": row[9],
        }
        rows.append({"key": key, "params": params})
    return rows


def _correlation_matrix_block(after: Frame) -> ReportBlock | None:
    """构造相关系数矩阵展示块。Args: after。"""
    columns: list[str] = []
    lookup: dict[tuple[str, str], float] = {}
    for row in after.rows:
        left, right = str(row[0]), str(row[1])
        if left not in columns:
            columns.append(left)
        if right not in columns:
            columns.append(right)
        value = row[2]
        if isinstance(value, (int, float)) and math.isfinite(value):
            rounded = round(float(value), 4)
            lookup[(left, right)] = rounded
            lookup[(right, left)] = rounded
    shown = columns[:MAX_LOADINGS]
    if len(shown) < MIN_MATRIX_COLUMNS:
        return None
    matrix = [[lookup.get((r, c), 0.0) for c in shown] for r in shown]
    block = structure_block(
        BlockAt(
            zone="charts",
            title="相关系数矩阵",
            port="frame",
            tier=TIER_LARGE,
            is_primary=True,
        ),
        ModelStructure(loadings=matrix),
    )
    payload = {
        **block.payload,
        "loading_rows": shown,
        "loading_columns": shown,
        "is_loadings_cut": len(columns) > len(shown),
    }
    return replace(block, payload=payload)


def _correlation_top_block(after: Frame) -> ReportBlock | None:
    """构造强相关非对角特征对排行块。Args: after。"""
    pairs: list[tuple[float, str, float]] = []
    for row in after.rows:
        left, right, value = str(row[0]), str(row[1]), row[2]
        if (
            left == right
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            continue
        pairs.append(
            (abs(float(value)), f"{left} × {right}", round(float(value), 4))
        )
    if not pairs:
        return None
    pairs.sort(key=lambda item: item[0], reverse=True)
    return breakdown_block(
        BlockAt(
            zone="charts",
            title="强相关特征对排行",
            port="frame",
            tier=TIER_SMALL,
            is_primary=False,
        ),
        Scale(label="按相关系数绝对值降序排列（相关不代表因果）"),
        [{"name": name, "value": value} for _, name, value in pairs[:20]],
    )

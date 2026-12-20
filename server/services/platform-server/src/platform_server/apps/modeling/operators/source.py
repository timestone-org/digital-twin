"""声明台账取数算子的参数结构、输出帧交接与数据质量报告。

设计背景见 docs/MODELING_DESIGN.md §3.3。
"""

from dataclasses import dataclass
from typing import Any, Literal, Self

from pydantic import Field, model_validator

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    PREFETCHED_KEY,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
    moment_field,
    table_field,
)
from platform_server.apps.modeling.operators.frame import (
    Frame,
    FrameColumn,
    Provenance,
    empty_keys,
    without_columns,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    MAX_BIN_COLUMNS,
    NOTE_HINT,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    ColumnBins,
    ColumnChange,
    Item,
    ReportBlock,
    RowCounts,
    TimeAxis,
    annotated,
    axis_block,
    bins_block,
    columns_block,
    rows_block,
)
from platform_server.apps.modeling.operators.steps import (
    Stage,
    axis_span,
    funnel_of,
    moment_text,
)

MAX_ROW_LIMIT = 200_000  # 单次取数行数硬上限
DEFAULT_ROW_LIMIT = 50_000  # 单次取数默认行数上限

PORT = "frame"  # 输出端口名
# 缺失总列数说明
NOTE_LEDGER_COLUMNS = "只点名取了几列，台账当前一共几列没跟着交进来"
NOTE_WINDOW_HIT = "触顶了，窗口里究竟命中多少行没跟着交进来"  # 缺失命中行数说明
NOTE_NO_ROWS = "这段窗口里一行都没取到，空不空无从谈起"  # 空窗口提示文案
NOTE_NO_BLANK = "{columns} 列 {rows} 行，一格空值都没有"  # 无缺失提示模板
LABEL_BLANK = "空的格"  # 原始空值分段标签
LABEL_UNCONVERTIBLE = "转坏的格"  # 类型转换失败分段标签
BLANK_RATIO_DIGITS = 6  # 空值率保留小数位

# 行来源枚举定义
type RowSource = Literal["collect", "manual", "import", "all"]


class LedgerSourceConfig(OperatorConfig):
    """台账取数的参数。"""

    table_code: str = table_field(
        title="数据台账", description="请选择提供训练数据的台账"
    )
    columns: list[str] = Field(
        default_factory=list[str],
        title="取数列",
        description="留空时读取全部列",
        json_schema_extra={"x-dt-widget": "column"},
    )
    since: str = moment_field(
        default="-90d",
        title="起始时刻",
        description="绝对时刻，或相对写法如 -90d / -12h",
    )
    until: str = moment_field(
        default="",
        title="截止时刻",
        description="留空时读取至当前时刻",
    )
    row_source: RowSource = Field(
        default="collect",
        title="记录来源",
        description=(
            "collect=周期采集；manual=人工录入；import=导入；"
            "all=全部来源（同一时刻可能有多行）"
        ),
    )
    row_limit: int = Field(
        default=DEFAULT_ROW_LIMIT,
        ge=1,
        le=MAX_ROW_LIMIT,
        title="行数上限",
        description="保留时间最近的记录，达到上限时会在运行记录中标注",
    )
    should_drop_empty_columns: bool = Field(
        default=False,
        title="排除全空列",
        description=(
            "排除查询时段内所有值均为空的列。" "下游算子引用已排除的列时将报错"
        ),
    )

    @model_validator(mode="after")
    def unique_columns(self) -> Self:
        """校验取数列清单不包含重复项。"""
        if len(self.columns) != len(set(self.columns)):
            raise ValueError("取数列不能重复")
        return self


@register_operator
class LedgerSource(OperatorBase):
    """从数据台账取一段数据。"""

    CODE = "ledger_source"  # 算子标识
    NAME = "台账取数"  # 算子名称
    DESCRIPTION = "按指定时间范围读取台账记录并生成特征帧"  # 算子描述
    CATEGORY = "source"  # 算子分类
    ICON = "table"  # 算子图标
    CONFIG_MODEL = LedgerSourceConfig  # 配置模型
    OUTPUTS = (  # 输出端口定义
        PortSpec(
            name="frame",
            contract=CONTRACT_FRAME,
            label="数据",
            description="取到的等宽矩阵，缺失保留为空",
        ),
    )
    ENABLED_IN_SERVING = False  # 推理链路跳过取数算子

    def __init__(self, config: OperatorConfig) -> None:
        """初始化台账取数算子。Args: config。"""
        super().__init__(config)
        self._taken: _Taken | None = None

    @property
    def _config(self) -> LedgerSourceConfig:
        """返回经类型校验的取数配置。"""
        # pragma: no cover  # 理由：注册表保证配置类型匹配
        if not isinstance(self.config, LedgerSourceConfig):  # pragma: no cover
            raise OperatorError("台账取数拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """声明显式选列时的输出列上界，留空返回未知。Args: config, inputs。"""
        del inputs
        picked = (
            config.columns if isinstance(config, LedgerSourceConfig) else []
        )
        return {"frame": tuple(picked) if picked else None}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """输出预取特征帧并按配置排除全空列。Args: inputs。"""
        frame = inputs.get(PREFETCHED_KEY)
        if not isinstance(frame, Frame):
            raise OperatorError("引擎没有为取数节点准备数据")
        if not frame.columns:
            raise OperatorError("这张台账当前一列都没有，取不出数据")
        empty = empty_keys(frame)
        if not self._config.should_drop_empty_columns:
            self._taken = _Taken(source=frame, kept=frame, empty=empty)
            return {"frame": frame}
        kept = without_columns(frame, empty)
        if not kept.columns:
            raise OperatorError("这段时间里每一列都是空值，没有列能往下走")
        self._taken = _Taken(source=frame, kept=kept, empty=empty)
        return {"frame": kept}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成取数漏斗、全空列、质量排名与时间覆盖报告。"""
        taken = self._taken
        if taken is None:
            return ()
        quality = _quality_block(taken)
        made = [
            _funnel_with_note(taken, self._config, quality),
            _empty_columns_block(taken, self._config),
        ]
        if quality is not None:
            made.append(quality)
        axis = _axis_block(taken, self.tz_offset_minutes)
        if axis is not None:
            made.append(axis)
        return tuple(made)


@dataclass(frozen=True)
class _Taken:
    """记录单次取数执行的原始帧、输出帧与全空列集合。"""

    source: Frame
    kept: Frame
    empty: tuple[str, ...]


def _funnel_with_note(
    taken: _Taken, config: LedgerSourceConfig, quality: ReportBlock | None
) -> ReportBlock:
    """构造取数漏斗并在无质量明细块时附加空值提示。

    Args: taken, config, quality。
    """
    funnel = _funnel_block(taken, config)
    if quality is not None:
        return funnel
    return annotated(funnel, NOTE_HINT, (_no_blank_note(taken),))


def _no_blank_note(taken: _Taken) -> str:
    """返回无缺失值时的漏斗提示文案。Args: taken。"""
    frame = taken.kept
    if frame.row_count <= 0:
        return NOTE_NO_ROWS
    return NOTE_NO_BLANK.format(
        columns=len(frame.columns), rows=frame.row_count
    )


def _funnel_block(taken: _Taken, config: LedgerSourceConfig) -> ReportBlock:
    """构造列与行的多级取数漏斗块。Args: taken, config。"""
    rows = taken.kept.row_count
    return rows_block(
        BlockAt(zone="step", title="取数漏斗", port=PORT, tier=TIER_SCALAR),
        RowCounts(before=rows, after=rows),
        funnel=funnel_of(
            (*_column_stages(taken, config), *_row_stages(taken, config))
        ),
    )


def _column_stages(
    taken: _Taken, config: LedgerSourceConfig
) -> tuple[Stage, ...]:
    """生成列筛选各阶段的漏斗数据。Args: taken, config。"""
    picked = len(taken.source.columns)
    total = None if config.columns else picked
    return (
        Stage(
            "台账列数",
            total,
            "列",
            "" if total is not None else NOTE_LEDGER_COLUMNS,
        ),
        Stage("选中", picked, "列"),
        Stage("丢空列后", len(taken.kept.columns), "列"),
    )


def _row_stages(taken: _Taken, config: LedgerSourceConfig) -> tuple[Stage, ...]:
    """生成行截取各阶段的漏斗数据。Args: taken, config。"""
    rows = taken.kept.row_count
    hit = None if taken.source.provenance.is_truncated else rows
    return (
        Stage(
            "窗口命中",
            hit,
            "行",
            "" if hit is not None else NOTE_WINDOW_HIT,
        ),
        Stage("行数上限", config.row_limit, "行"),
        Stage("实取", rows, "行"),
    )


def _empty_columns_block(
    taken: _Taken, config: LedgerSourceConfig
) -> ReportBlock:
    """构造全空列剔除统计报告块。Args: taken, config。"""
    dropped = taken.empty if config.should_drop_empty_columns else ()
    return columns_block(
        BlockAt(
            zone="step", title="全空列剔除统计", port=PORT, tier=TIER_SCALAR
        ),
        ColumnChange(
            removed=dropped,
            kept=len(taken.kept.columns),
            reason=_empty_reason(taken.empty, bool(dropped)),
        ),
    )


def _empty_reason(empty: tuple[str, ...], is_dropped: bool) -> str:
    """生成全空列处理结果说明。Args: empty, is_dropped。"""
    if is_dropped:
        return "这段时间里一个值都没有"
    if empty:
        return f"有 {len(empty)} 列整列全空，按配置留着了"
    return ""


def _axis_block(taken: _Taken, tz_offset_minutes: int) -> ReportBlock | None:
    """构造时间覆盖与请求区间报告块。Args: taken, tz_offset_minutes。"""
    index = taken.kept.index
    if not index:
        return None
    span = axis_span(index)
    return axis_block(
        BlockAt(
            zone="charts",
            title="时间覆盖",
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        TimeAxis(
            tz_offset_minutes=tz_offset_minutes,
            actual_since=moment_text(min(index)),
            actual_until=moment_text(max(index)),
            occupancy=span.occupancy,
            gaps=span.gaps,
            segments=_requested(taken.source.provenance),
        ),
    )


def _requested(source: Provenance) -> tuple[Item, ...]:
    """提取请求的时间区间分段数据。Args: source。"""
    if source.since is None or source.until is None:
        return ()
    return (
        {
            "since": int(source.since.timestamp() * 1000),
            "until": int(source.until.timestamp() * 1000),
            "label": "请求区间",
            "tone": "requested",
        },
    )


def _quality_block(taken: _Taken) -> ReportBlock | None:
    """构造按缺失与转坏格数排序的数据质量块。Args: taken。"""
    frame = taken.kept
    counted = [
        (column, sum(1 for row in frame.rows if row[position] is None))
        for position, column in enumerate(frame.columns)
    ]
    dirty = [pair for pair in counted if pair[1] > 0]
    if not dirty:
        return None
    dirty.sort(key=lambda pair: (-pair[1] - pair[0].coerce_failed, pair[0].key))
    return bins_block(
        BlockAt(
            zone="charts",
            title="缺失值数量排名",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=False,
        ),
        [
            _column_quality(column, nulls, frame.row_count)
            for column, nulls in dirty[:MAX_BIN_COLUMNS]
        ],
    )


def _column_quality(column: FrameColumn, nulls: int, total: int) -> ColumnBins:
    """计算单列原始空值率与转换失败率。Args: column, nulls, total。"""
    bad = min(column.coerce_failed, nulls)
    return ColumnBins(
        key=column.key,
        bins=[
            round((nulls - bad) / total, BLANK_RATIO_DIGITS),
            round(bad / total, BLANK_RATIO_DIGITS),
        ],
        labels=(LABEL_BLANK, LABEL_UNCONVERTIBLE),
        low=0.0,
        high=1.0,
    )

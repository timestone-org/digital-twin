"""提供类型归一、删除缺失与条件过滤算子的报告块构造能力。"""

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass

from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    CellValue,
    Frame,
    null_ratio_of,
    numbers_of,
)
from platform_server.apps.modeling.operators.reporting import (
    MAX_SAMPLES,
    NOTE_HINT,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    CellChange,
    ColumnBins,
    ColumnChange,
    Item,
    ReportBlock,
    RowCounts,
    annotated,
    bins_block,
    cells_block,
    columns_block,
    rows_block,
)
from platform_server.apps.modeling.operators.steps import (
    Spread,
    Stage,
    by_column,
    column_bins,
    dropped_bins,
    dtype_changes,
    funnel_of,
    ratio_of,
    samples_of,
    spread_of,
)

PORT = "frame"  # 报告挂载的输出端口名
NULL_RATIO_DIGITS = 6  # 空值率展示保留小数位数
OFF_AXIS_BLANK = "空值（不在这条轴上）"  # 离轴空值柱标签
# 转换失败处置说明
CAST_FATE: dict[str, str] = {"coerce": "当成空值放过", "error": "当场报错"}
CAST_TARGET: dict[str, str] = {  # 目标数据类型展示名称
    "number": "数值",
    "bool": "真假",
    "string": "文本",
}
NOTE_BLANK_COMPARED = "比较档一律丢弃，不拿它当 0 去比"  # 数值比较空值说明
NOTE_BLANK_JUDGED = "这一档专判空值，空与不空各有去向"  # 空值判定说明
NOTE_HOLED_ANY = "判据列里有一个空就丢这行"  # 任一空删行说明
NOTE_HOLED_ALL = "判据列全空才丢这行"  # 全空删行说明
NOTE_NO_BLANK = "{columns} 列 {rows} 行，一格空值都没有"  # 无空值提示模板
# 转换无空值提示模板
NOTE_CAST_NO_BLANK = "{columns} 列 {rows} 行，转前转后一格空值都没有"


@dataclass(frozen=True)
class Failed:
    """记录单列类型转换失败的次数与样例值。"""

    count: int
    samples: tuple[CellValue, ...]


@dataclass(frozen=True)
class Blame:
    """记录被删除行中各列空值计数与全空行数。"""

    counts: Mapping[str, int]
    all_blank: int


@dataclass(frozen=True)
class CastRun:
    """记录类型归一执行的输入输出与失败统计。"""

    before: Frame
    after: Frame
    failed: Mapping[str, Failed]
    target: str
    on_error: str


@dataclass(frozen=True)
class HoledRun:
    """记录按行删除缺失的执行上下文与归因。"""

    before: Frame
    after: Frame
    watched: tuple[str, ...]
    blame: Blame
    is_any: bool


@dataclass(frozen=True)
class EmptyRun:
    """记录按列删除空值率超限的执行上下文。"""

    before: Frame
    after: Frame
    ratios: Mapping[str, float]
    removed: tuple[str, ...]
    limit: float


@dataclass(frozen=True)
class FilterRun:
    """记录条件过滤执行的输入输出与空值丢弃统计。"""

    before: Frame
    after: Frame
    column: str
    blanks: int
    dropped_blank: int
    threshold: float
    is_blank_judge: bool


def failed_of(values: Sequence[CellValue], cast: Sequence[CellValue]) -> Failed:
    """统计转换前后由非空变为缺失的失败数与样例。Args: values, cast。"""
    lost = [
        origin
        for origin, got in zip(values, cast, strict=True)
        if origin is not None and got is None
    ]
    return Failed(len(lost), tuple(lost[:MAX_SAMPLES]))


def blame_of(frame: Frame, keys: Sequence[str], kept: Collection[int]) -> Blame:
    """统计被删除行中各判定列的空值次数与全空行数。Args: frame, keys, kept。"""
    positions = [frame.position_of(key) for key in keys]
    counts = dict.fromkeys(keys, 0)
    whole = 0
    for index, row in enumerate(frame.rows):
        if index in kept:
            continue
        blanks = [
            key
            for key, seat in zip(keys, positions, strict=True)
            if row[seat] is None
        ]
        for key in blanks:
            counts[key] += 1
        if len(blanks) == len(keys):
            whole += 1
    return Blame(counts, whole)


def cast_blocks(run: CastRun) -> tuple[ReportBlock, ...]:
    """构造类型归一的失败明细、类型对照与空值率报告块。Args: run。"""
    broken = _cast_cells_block(run)
    named = _cast_columns_block(run)
    spread = _cast_bins_block(run)
    if spread is not None:
        return (broken, named, spread)
    note = NOTE_CAST_NO_BLANK.format(
        columns=len(run.failed), rows=run.before.row_count
    )
    return (broken, _hinted(named, note))


def holed_blocks(run: HoledRun) -> tuple[ReportBlock, ...]:
    """构造按行删除缺失的行数归因与空值率报告块。Args: run。"""
    counted = _holed_rows_block(run)
    spread = _holed_bins_block(run)
    if spread is not None:
        return (counted, spread)
    note = NOTE_NO_BLANK.format(
        columns=len(run.watched), rows=run.before.row_count
    )
    return (_hinted(counted, note),)


def empty_blocks(run: EmptyRun) -> tuple[ReportBlock, ...]:
    """构造按列删除缺失的统计、删列明细与空值率报告块。Args: run。"""
    counted = _empty_rows_block(run)
    named = _empty_columns_block(run)
    spread = _empty_bins_block(run)
    if spread is not None:
        return (counted, named, spread)
    note = NOTE_NO_BLANK.format(
        columns=len(run.ratios), rows=run.before.row_count
    )
    return (_hinted(counted, note), named)


def filter_blocks(run: FilterRun) -> tuple[ReportBlock, ...]:
    """构造条件过滤的行数统计与分布报告块。Args: run。"""
    counted = (_filter_rows_block(run),)
    spread = _filter_bins_block(run)
    return counted if spread is None else (*counted, spread)


def _cast_cells_block(run: CastRun) -> ReportBlock:
    """构造各列类型转换失败计数与样例值报告块。Args: run。"""
    ranked = sorted(
        (key for key, found in run.failed.items() if found.count > 0),
        key=lambda key: (-run.failed[key].count, key),
    )
    return cells_block(
        BlockAt(
            zone="step", title="类型转换失败统计", port=PORT, tier=TIER_SMALL
        ),
        [
            CellChange(
                key=key,
                changed=run.failed[key].count,
                samples=samples_of(run.failed[key].samples),
            )
            for key in ranked
        ],
    )


def _cast_columns_block(run: CastRun) -> ReportBlock:
    """构造发生变更的列类型对照报告块。Args: run。"""
    return columns_block(
        BlockAt(zone="step", title="类型对照", port=PORT, tier=TIER_SCALAR),
        ColumnChange(
            kept=len(run.after.columns),
            dtype_before=dtype_changes(
                _dtypes(run.before), _dtypes(run.after), limit=None
            ),
            reason=(
                f"{len(run.failed)} 列转成{CAST_TARGET[run.target]}，"
                f"转不动的{CAST_FATE[run.on_error]}"
            ),
        ),
    )


def _cast_bins_block(run: CastRun) -> ReportBlock | None:
    """构造转换前后各列空值率对比报告块。Args: run。"""
    rows = run.before.row_count
    ranked = sorted(run.failed, key=lambda key: (-run.failed[key].count, key))
    paired = {
        key: (
            _rounded(null_ratio_of(run.before, key), rows),
            _rounded(null_ratio_of(run.after, key), rows),
        )
        for key in ranked
    }
    if _is_all_zero(one for pair in paired.values() for one in pair):
        return None
    return bins_block(
        BlockAt(
            zone="charts",
            title="转换前后空值率",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=True,
        ),
        [_ratio_bins(key, paired[key]) for key in ranked],
    )


def _holed_rows_block(run: HoledRun) -> ReportBlock:
    """构造按行删除缺失的行数漏斗与列归因报告块。Args: run。"""
    before = run.before.row_count
    after = run.after.row_count
    return rows_block(
        BlockAt(
            zone="step", title="缺失行删除统计", port=PORT, tier=TIER_SCALAR
        ),
        RowCounts(
            before=before,
            after=after,
            dropped=before - after,
            dropped_blank=run.blame.all_blank,
            ratio_actual=ratio_of(after, before),
        ),
        funnel=funnel_of(
            (
                Stage("进来", before, "行"),
                Stage(
                    "被判缺失",
                    before - after,
                    "行",
                    NOTE_HOLED_ANY if run.is_any else NOTE_HOLED_ALL,
                ),
                Stage("留下", after, "行"),
            )
        ),
        by_column=by_column(run.blame.counts, whole=before - after),
    )


def _holed_bins_block(run: HoledRun) -> ReportBlock | None:
    """构造判定列的空值率分布报告块。Args: run。"""
    rows = run.before.row_count
    ratios = {key: null_ratio_of(run.before, key) for key in run.watched}
    ranked = sorted(ratios, key=lambda key: (-ratios[key], key))
    if _is_all_zero(_rounded(ratios[key], rows) for key in ranked):
        return None
    return bins_block(
        BlockAt(
            zone="charts",
            title="判据列的空值率",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=True,
        ),
        [_ratio_bins(key, (_rounded(ratios[key], rows),)) for key in ranked],
    )


def _empty_rows_block(run: EmptyRun) -> ReportBlock:
    """构造按列删除缺失的列数统计与漏斗报告块。Args: run。"""
    rows = run.before.row_count
    gone = set(run.removed)
    kept = [key for key in run.ratios if key not in gone]
    peak = max((run.ratios[key] for key in kept), default=None)
    return rows_block(
        BlockAt(
            zone="step", title="空值率超限列统计", port=PORT, tier=TIER_SCALAR
        ),
        RowCounts(
            before=rows,
            after=rows,
            ratio_configured=run.limit,
            ratio_actual=None if peak is None else _rounded(peak, rows),
        ),
        funnel=funnel_of(
            (
                Stage("进来", len(run.before.columns), "列"),
                *(
                    (Stage("参与判定", len(run.ratios), "列"),)
                    if len(run.ratios) != len(run.before.columns)
                    else ()
                ),
                Stage("空值率超过阈值", len(run.removed), "列"),
                Stage("留下", len(run.after.columns), "列"),
            )
        ),
    )


def _empty_columns_block(run: EmptyRun) -> ReportBlock:
    """构造已删除列名与原因报告块。Args: run。"""
    return columns_block(
        BlockAt(zone="step", title="已删除列", port=PORT, tier=TIER_SMALL),
        ColumnChange(
            removed=run.removed,
            kept=len(run.after.columns),
            reason=(
                "所选列中" if len(run.ratios) != len(run.before.columns) else ""
            )
            + f"空值率超过 {run.limit} 的列被丢掉",
        ),
    )


def _empty_bins_block(run: EmptyRun) -> ReportBlock | None:
    """构造各列空值率与阈值对比报告块。Args: run。"""
    rows = run.before.row_count
    mark: Item = {"at": run.limit, "label": "阈值", "intent": "danger"}
    ranked = sorted(run.ratios, key=lambda key: (-run.ratios[key], key))
    if _is_all_zero(_rounded(run.ratios[key], rows) for key in ranked):
        return None
    return bins_block(
        BlockAt(
            zone="charts",
            title="各列空值率",
            port=PORT,
            tier=TIER_SMALL,
            is_primary=True,
        ),
        [
            _ratio_bins(key, (_rounded(run.ratios[key], rows),), (mark,))
            for key in ranked
        ],
    )


def _filter_rows_block(run: FilterRun) -> ReportBlock:
    """构造条件过滤的行数漏斗统计报告块。Args: run。"""
    before = run.before.row_count
    after = run.after.row_count
    return rows_block(
        BlockAt(zone="step", title="条件过滤", port=PORT, tier=TIER_SCALAR),
        RowCounts(
            before=before,
            after=after,
            dropped=before - after,
            dropped_blank=run.dropped_blank,
            ratio_actual=ratio_of(after, before),
        ),
        funnel=funnel_of(
            (
                Stage("进来", before, "行"),
                Stage("空值", run.blanks, "行", _blank_note(run)),
                Stage("不合条件", before - after - run.dropped_blank, "行"),
                Stage("留下", after, "行"),
            )
        ),
    )


def _blank_note(run: FilterRun) -> str:
    """返回当前过滤条件下空值处理口径说明。Args: run。"""
    return NOTE_BLANK_JUDGED if run.is_blank_judge else NOTE_BLANK_COMPARED


def _filter_bins_block(run: FilterRun) -> ReportBlock | None:
    """构造数值筛选列的分布及阈值标注报告块。Args: run。"""
    if run.before.column_of(run.column).dtype != DTYPE_NUMBER:
        return None
    marks: tuple[Item, ...] = (
        ()
        if run.is_blank_judge
        else ({"at": run.threshold, "label": "阈值", "intent": "danger"},)
    )
    before = spread_of(numbers_of(run.before, run.column))
    return bins_block(
        BlockAt(
            zone="charts",
            title="判据列的分布",
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        [
            column_bins(
                run.column,
                before,
                off_label=OFF_AXIS_BLANK,
                marks=marks,
                dropped=_filter_dropped(run, before),
            )
        ],
    )


def _filter_dropped(run: FilterRun, before: Spread) -> list[float]:
    """计算过滤前后同分桶下各桶被筛选掉的行数。Args: run, before。"""
    after = spread_of(
        numbers_of(run.after, run.column),
        buckets=len(before.counts),
        low=before.low,
        high=before.high,
    )
    return dropped_bins(before, after)


def _dtypes(frame: Frame) -> dict[str, str]:
    """返回帧中各列名到数据类型标识的映射。Args: frame。"""
    return {column.key: column.dtype for column in frame.columns}


def _rounded(ratio: float, rows: int) -> float | None:
    """按展示精度舍入空值率，空帧返回 None。Args: ratio, rows。"""
    return None if rows <= 0 else round(ratio, NULL_RATIO_DIGITS)


def _is_all_zero(ratios: Iterable[float | None]) -> bool:
    """判断给定空值率序列是否非空且全部为零。Args: ratios。"""
    found = list(ratios)
    return bool(found) and all(ratio == 0 for ratio in found)


def _hinted(block: ReportBlock, note: str) -> ReportBlock:
    """为报告块附加提示说明文本。Args: block, note。"""
    return annotated(block, NOTE_HINT, (note,))


def _ratio_bins(
    key: str, ratios: Sequence[float | None], marks: Sequence[Item] = ()
) -> ColumnBins:
    """构造单列的空值率分桶展示结构。Args: key, ratios, marks。"""
    return ColumnBins(
        key=key,
        bins=[ratio for ratio in ratios if ratio is not None],
        low=0.0,
        high=1.0,
        marks=marks,
    )

"""生成滞后与滚动统计步骤的新增列、空行、样本数与窗口示意报告块。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from itertools import pairwise

from platform_server.apps.modeling.operators.reporting import (
    MAX_BIN_COLUMNS,
    MAX_ROW_COLUMNS,
    MAX_SEGMENTS,
    NOTE_ALERT,
    NOTE_HINT,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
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
    column_bins,
    ratio_of,
    spread_of,
)

PORT = "frame"  # 输出端口名

SERVING_ALERT = (  # 推理期不可服务告警文案
    "这一步让整条流水线不可上线：推理时只有一行，"
    "算不出「前几期的值」与「近几期的统计量」，发布那一步会拦下来"
)
DENOMINATOR_ALERT = (  # 有效样本数不一致告警文案
    "窗口里的空值先被滤掉再折，所以分母逐行不同："
    "「{key}」有 {partial} 行的窗口没填满（最少的一行只用了 {fewest} 个点），"
    "它们与用满 {window} 个点算出来的结果在图上长得一模一样"
)
ORDER_NOTE = (  # 按行序计算提示文案
    "按帧的行序往前数，不按时刻：中间插了会改行序的算子（排序、随机切分）"
    "之后这几列整片是错的，图校验也拦不住这一条"
)
OUT_OF_ORDER_ALERT = (  # 输入乱序告警文案
    "这份数据的行序不是时间顺序（上游排过序或拼接过），"
    "按行序往前数出来的这几列整片是错的——请先按时刻排序再接这一步"
)
ZERO_FILL_NOTE = (  # 头部空值说明文案
    "开头那几行是空值不是 0：填 0 会把「还没有历史」说成「历史上是 0」，"
    "而模型学到的是后者"
)
WINDOW_NOTE = (  # 窗口边界说明文案
    "窗口连当前行一起数：窗口 {window} 就是「当前行 + 前 {before} 行」"
)
FULL_WINDOW_NOTE = (  # 有效样本数统计范围说明文案
    "只数了窗口已满的那些行：开头 {head} 行本来就给空值，不进这张图"
)
CUT_NOTE = "档位太多，示意图只画得下前 {kept} 个"  # 示意图截断提示文案


@dataclass(frozen=True)
class LagRun:
    """滞后特征步骤的执行摘要。"""

    #: 生成的列名与对应滞后期数
    made: tuple[tuple[str, int], ...]
    sources: tuple[str, ...]
    #: 实际生效的滞后档位
    lags: tuple[int, ...]
    #: 配置中声明的档位数量
    configured: int
    kept: int
    rows: int
    #: 时间索引是否存在乱序
    is_out_of_order: bool = False


@dataclass(frozen=True)
class RollingRun:
    """滚动统计步骤的执行摘要。"""

    #: 生成的列名与对应源列名
    made: tuple[tuple[str, str], ...]
    sources: tuple[str, ...]
    stats: tuple[str, ...]
    window: int
    kept: int
    rows: int
    #: 各源列在满窗口行上的有效样本数
    counts: Mapping[str, Sequence[int]]
    #: 时间索引是否存在乱序
    is_out_of_order: bool = False


def valid_counts(values: Sequence[float | None], window: int) -> list[int]:
    """计算各满窗口行内的有效样本数。Args: values, window。"""
    made: list[int] = []
    present = 0
    for seat, value in enumerate(values):
        if value is not None:
            present += 1
        gone = seat - window
        if gone >= 0 and values[gone] is not None:
            present -= 1
        if seat + 1 >= window:
            made.append(present)
    return made


def lag_blocks(run: LagRun) -> tuple[ReportBlock, ...]:
    """生成滞后特征步骤的结果报告块。Args: run。"""
    return (
        _order_alerted(_lag_columns(run), run.is_out_of_order),
        _lag_rows(run),
        _lag_axis(run),
    )


def rolling_blocks(run: RollingRun) -> tuple[ReportBlock, ...]:
    """生成滚动统计步骤的结果报告块。Args: run。"""
    return (
        _order_alerted(_rolling_columns(run), run.is_out_of_order),
        _rolling_rows(run),
        _rolling_bins(run),
        _rolling_axis(run),
    )


def _lag_columns(run: LagRun) -> ReportBlock:
    """生成滞后新增列与档位报告块。Args: run。"""
    listed = "、".join(str(lag) for lag in run.lags)
    block = columns_block(
        BlockAt(
            zone="step", title="新增列与实际档位", port=PORT, tier=TIER_SMALL
        ),
        ColumnChange(
            added=[key for key, _ in run.made],
            kept=run.kept,
            reason=(
                f"{len(run.sources)} 列 × {len(run.lags)} 个档位造出 "
                f"{len(run.made)} 列；参数里写了 {run.configured} 个档位，"
                f"去重排序之后是 {listed}"
            ),
        ),
    )
    return _hinted(_alerted(block, (SERVING_ALERT,)), (ORDER_NOTE,))


def _lag_rows(run: LagRun) -> ReportBlock:
    """生成滞后头部空行统计报告块。Args: run。"""
    ranked = sorted(
        (
            {
                "key": key,
                "count": min(lag, run.rows),
                "ratio": ratio_of(min(lag, run.rows), run.rows),
            }
            for key, lag in run.made
        ),
        key=lambda item: (-int(str(item["count"])), str(item["key"])),
    )
    block = rows_block(
        BlockAt(zone="step", title="头部空行", port=PORT, tier=TIER_SCALAR),
        RowCounts(before=run.rows, after=run.rows),
        by_column=ranked[:MAX_ROW_COLUMNS],
    )
    return _hinted(block, (ZERO_FILL_NOTE,))


def _lag_axis(run: LagRun) -> ReportBlock:
    """生成滞后窗口偏移示意报告块。Args: run。"""
    kept = run.lags[: MAX_SEGMENTS - 1]
    latest = max(kept) if kept else 0
    segments: list[Item] = [
        {
            "label": "当前行",
            "tone": "primary",
            "since": latest,
            "until": latest + 1,
            "lag": 0,
        }
    ]
    segments.extend(
        {
            "label": f"滞后 {lag} 期取的那一行",
            "tone": "secondary",
            "since": latest - lag,
            "until": latest - lag + 1,
            "lag": lag,
        }
        for lag in kept
    )
    block = _indexed(
        axis_block(
            BlockAt(
                zone="charts",
                title="窗口示意",
                port=PORT,
                tier=TIER_SMALL,
                is_primary=True,
            ),
            TimeAxis(segments=segments),
        )
    )
    cut = CUT_NOTE.format(kept=len(kept))
    return _hinted(block, () if len(kept) == len(run.lags) else (cut,))


def _rolling_columns(run: RollingRun) -> ReportBlock:
    """生成滚动统计新增列报告块。Args: run。"""
    block = columns_block(
        BlockAt(zone="step", title="新增列", port=PORT, tier=TIER_SMALL),
        ColumnChange(
            added=[key for key, _ in run.made],
            kept=run.kept,
            reason=(
                f"{len(run.sources)} 列 × {len(run.stats)} 个统计量造出 "
                f"{len(run.made)} 列，窗口 {run.window} 行"
            ),
        ),
    )
    hinted = _hinted(
        block,
        (
            WINDOW_NOTE.format(window=run.window, before=run.window - 1),
            ORDER_NOTE,
        ),
    )
    return _alerted(hinted, (SERVING_ALERT,))


def _rolling_rows(run: RollingRun) -> ReportBlock:
    """生成滚动统计空行统计报告块。Args: run。"""
    head = min(run.window - 1, run.rows)
    ranked = sorted(
        (_rolling_row(run, key, source, head) for key, source in run.made),
        key=lambda item: (-int(str(item["count"])), str(item["key"])),
    )
    block = rows_block(
        BlockAt(zone="step", title="空掉的行", port=PORT, tier=TIER_SCALAR),
        RowCounts(before=run.rows, after=run.rows),
        by_column=ranked[:MAX_ROW_COLUMNS],
    )
    return _alerted(_hinted(block, (ZERO_FILL_NOTE,)), _denominator(run))


def _rolling_row(run: RollingRun, key: str, source: str, head: int) -> Item:
    """构造单列的空行统计条目。Args: run, key, source, head。"""
    empty = sum(1 for count in run.counts.get(source, ()) if count == 0)
    return {
        "key": key,
        "count": head + empty,
        "ratio": ratio_of(head + empty, run.rows),
        "head": head,
        "empty": empty,
    }


def _denominator(run: RollingRun) -> tuple[str, ...]:
    """生成窗口未满的有效样本数告警提示。Args: run。"""
    worst = ""
    partial = 0
    for source in run.sources:
        counted = [
            count for count in run.counts.get(source, ()) if count < run.window
        ]
        if len(counted) > partial:
            worst = source
            partial = len(counted)
    if not worst:
        return ()
    fewest = min(run.counts.get(worst, ()) or (0,))
    return (
        DENOMINATOR_ALERT.format(
            key=worst, partial=partial, fewest=fewest, window=run.window
        ),
    )


def _rolling_bins(run: RollingRun) -> ReportBlock:
    """生成逐行有效样本数分布报告块。Args: run。"""
    head = min(run.window - 1, run.rows)
    block = bins_block(
        BlockAt(
            zone="charts",
            title="逐行有效样本数",
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        [
            column_bins(
                source,
                spread_of(
                    [float(count) for count in run.counts.get(source, ())],
                    low=0.0,
                    high=float(run.window),
                ),
                off_label="窗口没满的行",
                marks=(
                    {
                        "at": float(run.window),
                        "label": "窗口填满",
                        "intent": "info",
                    },
                ),
            )
            for source in run.sources[:MAX_BIN_COLUMNS]
        ],
    )
    return _hinted(block, (FULL_WINDOW_NOTE.format(head=head),))


def _rolling_axis(run: RollingRun) -> ReportBlock:
    """生成滚动窗口范围示意报告块。Args: run。"""
    segments: list[Item] = [
        {
            "label": f"窗口 {run.window} 行",
            "tone": "primary",
            "since": 0,
            "until": run.window,
            "lag": run.window - 1,
        },
        {
            "label": "当前行",
            "tone": "secondary",
            "since": run.window - 1,
            "until": run.window,
            "lag": 0,
        },
    ]
    block = _indexed(
        axis_block(
            BlockAt(
                zone="charts",
                title="窗口示意",
                port=PORT,
                tier=TIER_SMALL,
                is_primary=False,
            ),
            TimeAxis(segments=segments),
        )
    )
    return _hinted(
        block,
        (WINDOW_NOTE.format(window=run.window, before=run.window - 1),),
    )


def _indexed(block: ReportBlock) -> ReportBlock:
    """将报告块时间轴标记为行序号刻度。Args: block。"""
    return replace(block, payload={**block.payload, "scale": "index"})


def _hinted(block: ReportBlock, notes: Sequence[str]) -> ReportBlock:
    """为报告块附加提示说明。Args: block, notes。"""
    return annotated(block, NOTE_HINT, notes)


def is_out_of_order(index: Sequence[int] | None) -> bool:
    """判断时间索引是否存在逆序位置。Args: index。"""
    return index is not None and any(
        right < left for left, right in pairwise(index)
    )


def _order_alerted(block: ReportBlock, is_disordered: bool) -> ReportBlock:
    """在输入乱序时为报告块附加告警。Args: block, is_disordered。"""
    return _alerted(block, (OUT_OF_ORDER_ALERT,)) if is_disordered else block


def _alerted(block: ReportBlock, alerts: Sequence[str]) -> ReportBlock:
    """为报告块附加告警提示。Args: block, alerts。"""
    return annotated(block, NOTE_ALERT, alerts)

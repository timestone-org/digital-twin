"""定义算子结果报告块的数据结构、限额常量与构造方法。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Literal, get_args

# 单条明细映射类型
type Item = Mapping[str, Any]

# 支持的结果报告块类型
BlockKind = Literal[
    "rows",
    "columns",
    "cells",
    "fits",
    "bins",
    "axis",
    "breakdown",
    "structure",
]

BLOCK_KINDS: tuple[str, ...] = tuple(get_args(BlockKind))  # 全部报告块类型元组

# 结果报告展示分区类型
Zone = Literal["step", "stats", "charts", "formula", "table"]

ZONES: tuple[str, ...] = tuple(get_args(Zone))  # 全部展示分区顺序元组

# 报告块说明级别
type NoteLevel = Literal["alert", "hint"]

NOTE_ALERT: NoteLevel = "alert"  # 告警级说明级别
NOTE_HINT: NoteLevel = "hint"  # 提示级说明级别

TIER_SCALAR = 0  # 标量载荷降档等级
TIER_SMALL = 1  # 小数组载荷降档等级
TIER_LARGE = 2  # 大数组载荷降档等级

MAX_FUNNEL = 6  # 漏斗级数上限
MAX_ROW_COLUMNS = 12  # 行数归因列数上限
MAX_COLUMN_NAMES = 60  # 增删列名列表上限
MAX_DTYPE_BEFORE = 12  # 类型变更前记录上限
MAX_CELL_COLUMNS = 12  # 单元格变更列数上限
MAX_SAMPLES = 3  # 单列变更样例数上限
MAX_FIT_COLUMNS = 60  # 拟合明细列数上限
MAX_BIN_COLUMNS = 8  # 分布直方图列数上限
MAX_BINS = 40  # 单列分箱数上限
MAX_MARKS = 4  # 单列参考线数上限
MAX_OCCUPANCY = 200  # 时间轴占用率点数上限
MAX_GAPS = 20  # 时间轴缺口记录上限
MAX_SEGMENTS = 20  # 时间轴区段记录上限
MAX_ITEMS = 60  # 分项明细条数上限
MAX_IMPORTANCES = 60  # 特征重要性条数上限
MAX_RANGES = 60  # 特征训练区间条数上限
MAX_TREE_NODES = 31  # 代表树节点数上限
MAX_PDP = 10  # 部分依赖曲线条数上限
MAX_PDP_POINTS = 20  # 单条部分依赖点数上限
MAX_LOADINGS = 20  # 载荷矩阵行数上限
MAX_LOADING_WIDTH = 20  # 载荷矩阵列数上限
MAX_EXPLAINED = 20  # 解释方差序列长度上限
MAX_CLOUD_POINTS = 200  # 单张散点图点数上限


@dataclass(frozen=True)
class ReportBlock:
    """单个结果报告块的数据结构。"""

    kind: BlockKind
    zone: Zone
    #: 所属输出端口名，空串表示节点级报告块
    port: str
    title: str
    #: 载荷降档等级
    tier: int
    payload: dict[str, Any]


@dataclass(frozen=True)
class BlockAt:
    """报告块的展示位置与元数据。"""

    zone: Zone
    title: str
    port: str = ""
    tier: int = TIER_SCALAR
    #: 图区主体图标识
    is_primary: bool | None = None


@dataclass(frozen=True)
class RowCounts:
    """算子执行前后的行数统计。"""

    before: int
    after: int
    dropped: int = 0
    dropped_blank: int = 0
    #: 配置的目标比例
    ratio_configured: float | None = None
    #: 实际执行比例
    ratio_actual: float | None = None


@dataclass(frozen=True)
class ColumnChange:
    """算子执行前后的列变更摘要。"""

    added: Sequence[str] = ()
    removed: Sequence[str] = ()
    #: 输出总列数
    kept: int = 0
    #: 变更前的列类型记录
    dtype_before: Sequence[Item] = ()
    reason: str = ""


@dataclass(frozen=True)
class CellChange:
    """单列单元格修改统计与样例。"""

    key: str
    changed: int
    low: float | None = None
    high: float | None = None
    #: 修改前的原始值样例
    samples: Sequence[float | str | None] = ()


@dataclass(frozen=True)
class ColumnBins:
    """单列分箱分布及参考线描述。"""

    key: str
    bins: Sequence[float] = ()
    #: 柱状条目名称列表
    labels: Sequence[str] = ()
    #: 各分箱被丢弃的行数
    dropped: Sequence[float] = ()
    #: 正态参考曲线参数
    curve: Item | None = None
    #: 坐标轴下界
    low: float | None = None
    high: float | None = None
    #: 参考线标记列表
    marks: Sequence[Item] = ()
    #: 轴外样本统计
    off_axis: Item | None = None


@dataclass(frozen=True)
class TimeAxis:
    """时间轴覆盖范围与占用缺口摘要。"""

    bucket_ms: int | None = None
    tz_offset_minutes: int = 0
    #: 实际覆盖起止时刻（UTC RFC3339）
    actual_since: str | None = None
    actual_until: str | None = None
    #: 时间桶占用率序列
    occupancy: Sequence[float] = ()
    #: 缺口与区段明细列表
    gaps: Sequence[Item] = ()
    segments: Sequence[Item] = ()


@dataclass(frozen=True)
class Scale:
    """分项指标的度量口径。"""

    label: str = ""
    unit: str = ""
    #: 评分区间类型标识
    score_kind: str = ""
    baseline: float | None = None


@dataclass(frozen=True)
class Pdp:
    """单个特征的部分依赖曲线数据。"""

    key: str
    points: Sequence[Sequence[float]] = ()


@dataclass(frozen=True)
class Cloud:
    """散点图数据与坐标轴标签。"""

    key: str
    name: str
    #: 散点图模式标识
    mode: str
    x_label: str
    y_label: str
    points: Sequence[Sequence[float]] = ()


@dataclass(frozen=True)
class ModelStructure:
    """模型内部结构摘要数据。"""

    importances: Sequence[Item] = ()
    #: 各特征训练取值区间
    ranges: Sequence[Item] = ()
    #: 限深代表树结构
    tree: Item | None = None
    pdp: Sequence[Pdp] = ()
    #: 散点图集合
    clouds: Sequence[Cloud] = ()
    loadings: Sequence[Sequence[float]] = ()
    explained: Sequence[float] = ()


def rows_block(
    at: BlockAt,
    counts: RowCounts,
    *,
    funnel: Sequence[Item] = (),
    by_column: Sequence[Item] = (),
) -> ReportBlock:
    """构造行数变更统计报告块。Args: at, counts, funnel, by_column。"""
    payload: dict[str, Any] = {
        "before": counts.before,
        "after": counts.after,
        "dropped": counts.dropped,
        "dropped_blank": counts.dropped_blank,
        "ratio_configured": counts.ratio_configured,
        "ratio_actual": counts.ratio_actual,
        "funnel": _items(funnel, MAX_FUNNEL),
        "funnel_total": len(funnel),
        "by_column": _items(by_column, MAX_ROW_COLUMNS),
    }
    return _block("rows", at, payload)


def columns_block(at: BlockAt, change: ColumnChange) -> ReportBlock:
    """构造列变更统计报告块。Args: at, change。"""
    payload: dict[str, Any] = {
        "added": list(change.added[:MAX_COLUMN_NAMES]),
        "added_total": len(change.added),
        "removed": list(change.removed[:MAX_COLUMN_NAMES]),
        "removed_total": len(change.removed),
        "kept": change.kept,
        "dtype_before": _items(change.dtype_before, MAX_DTYPE_BEFORE),
        "dtype_before_total": len(change.dtype_before),
        "reason": change.reason,
    }
    return _block("columns", at, payload)


def cells_block(at: BlockAt, by_column: Sequence[CellChange]) -> ReportBlock:
    """构造单元格修改统计报告块。Args: at, by_column。"""
    payload: dict[str, Any] = {
        "by_column": [
            {
                "key": item.key,
                "changed": item.changed,
                "low": item.low,
                "high": item.high,
                "samples": list(item.samples[:MAX_SAMPLES]),
            }
            for item in by_column[:MAX_CELL_COLUMNS]
        ]
    }
    return _block("cells", at, payload)


def fits_block(
    at: BlockAt,
    *,
    method: str,
    train_rows: int,
    total_rows: int,
    by_column: Sequence[Item] = (),
) -> ReportBlock:
    """构造拟合参数摘要报告块。

    Args: at, method, train_rows, total_rows, by_column。
    """
    payload: dict[str, Any] = {
        "method": method,
        "train_rows": train_rows,
        "total_rows": total_rows,
        "by_column": _items(by_column, MAX_FIT_COLUMNS),
    }
    return _block("fits", at, payload)


def bins_block(at: BlockAt, by_column: Sequence[ColumnBins]) -> ReportBlock:
    """构造分布分箱报告块。Args: at, by_column。"""
    payload: dict[str, Any] = {
        "by_column": [
            {
                "key": item.key,
                "bins": list(item.bins[:MAX_BINS]),
                "labels": list(item.labels[:MAX_BINS]),
                "dropped": list(item.dropped[:MAX_BINS]),
                "low": item.low,
                "high": item.high,
                "marks": _items(item.marks, MAX_MARKS),
                "off_axis": _mapping(item.off_axis),
                "curve": _mapping(item.curve),
            }
            for item in by_column[:MAX_BIN_COLUMNS]
        ]
    }
    return _block("bins", at, payload)


def axis_block(at: BlockAt, axis: TimeAxis) -> ReportBlock:
    """构造时间轴变更与占用报告块。Args: at, axis。"""
    payload: dict[str, Any] = {
        "bucket_ms": axis.bucket_ms,
        "tz_offset_minutes": axis.tz_offset_minutes,
        "actual_since": axis.actual_since,
        "actual_until": axis.actual_until,
        "occupancy": list(axis.occupancy[:MAX_OCCUPANCY]),
        "gaps": _items(axis.gaps, MAX_GAPS),
        "segments": _items(axis.segments, MAX_SEGMENTS),
    }
    return _block("axis", at, payload)


def breakdown_block(
    at: BlockAt, scale: Scale, items: Sequence[Item]
) -> ReportBlock:
    """构造分项数值明细报告块。Args: at, scale, items。"""
    payload: dict[str, Any] = {
        "label": scale.label,
        "unit": scale.unit,
        "score_kind": scale.score_kind,
        "baseline": scale.baseline,
        "items": _items(items, MAX_ITEMS),
    }
    return _block("breakdown", at, payload)


def structure_block(at: BlockAt, structure: ModelStructure) -> ReportBlock:
    """构造模型内部结构报告块。Args: at, structure。"""
    payload: dict[str, Any] = {
        "importances": _items(structure.importances, MAX_IMPORTANCES),
        "ranges": _items(structure.ranges, MAX_RANGES),
        "tree": _tree(structure.tree),
        "pdp": [
            {"key": item.key, "points": _points(item.points, MAX_PDP_POINTS)}
            for item in structure.pdp[:MAX_PDP]
        ],
        "clouds": [
            {
                "key": item.key,
                "name": item.name,
                "mode": item.mode,
                "x_label": item.x_label,
                "y_label": item.y_label,
                "points": _points(item.points, MAX_CLOUD_POINTS),
            }
            for item in structure.clouds
        ],
        "loadings": [
            list(row[:MAX_LOADING_WIDTH])
            for row in structure.loadings[:MAX_LOADINGS]
        ],
        "explained": list(structure.explained[:MAX_EXPLAINED]),
    }
    return _block("structure", at, payload)


def annotated(
    block: ReportBlock, level: NoteLevel, texts: Sequence[str]
) -> ReportBlock:
    """为报告块附加指定级别的说明文本。Args: block, level, texts。"""
    kept = [{"level": level, "text": text} for text in texts if text]
    if not kept:
        return block
    before: Sequence[Any] = block.payload.get("notes") or ()
    return replace(block, payload={**block.payload, "notes": [*before, *kept]})


def _block(
    kind: BlockKind, at: BlockAt, payload: dict[str, Any]
) -> ReportBlock:
    """组装基础报告块对象。Args: kind, at, payload。"""
    marked = (
        payload
        if at.is_primary is None
        else {**payload, "is_primary": at.is_primary}
    )
    return ReportBlock(
        kind=kind,
        zone=at.zone,
        port=at.port,
        title=at.title,
        tier=at.tier,
        payload=marked,
    )


def _items(items: Sequence[Item], limit: int) -> list[dict[str, Any]]:
    """截断明细序列并复制为字典列表。Args: items, limit。"""
    return [dict(item) for item in items[:limit]]


def _points(points: Sequence[Sequence[float]], limit: int) -> list[list[float]]:
    """截断坐标点序列并复制为列表。Args: points, limit。"""
    return [list(point) for point in points[:limit]]


def _mapping(item: Item | None) -> dict[str, Any] | None:
    """将可选映射复制为普通字典。Args: item。"""
    return None if item is None else dict(item)


def _tree(tree: Item | None) -> dict[str, Any] | None:
    """将代表树节点列表截断至上限。Args: tree。"""
    if tree is None:
        return None
    kept = dict(tree)
    nodes: Sequence[Item] = kept.get("nodes") or ()
    kept["nodes"] = _items(nodes, MAX_TREE_NODES)
    return kept

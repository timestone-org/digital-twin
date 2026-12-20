"""生成主成分分析结果中的压缩说明、解释方差载荷与线性组合报告块。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from platform_server.apps.modeling.operators.reporting import (
    MAX_EXPLAINED,
    MAX_LOADING_WIDTH,
    MAX_LOADINGS,
    NOTE_HINT,
    TIER_LARGE,
    TIER_SMALL,
    BlockAt,
    ColumnChange,
    Item,
    ModelStructure,
    ReportBlock,
    annotated,
    columns_block,
    fits_block,
    structure_block,
)

PORT = "frame"  # 输出端口名
MAX_TERMS = 6  # 单条主成分展示的最大权重项数
WEIGHT_DIGITS = 6  # 权重与比例保留的小数位数

BLANK_NOTE = (  # 缺失值约束说明
    "这一步要求上游先把缺失填掉：压的这几列里只要有一格是空的，整步会当场报错"
)
OPAQUE_NOTE = (  # 主成分含义说明
    "pc1…pcK 没有物理含义：每一列 = 各原列先减去自己的中心点、"
    "再按一组权重加起来。哪几列占大头见「怎么算的」那一段与载荷矩阵"
)
# 载荷矩阵截断说明
CUT_NOTE = "轴或列太多，载荷矩阵只画得下前 {rows} 条轴 × 前 {columns} 列"
# 线性组合项数截断说明
TERMS_NOTE = (
    "每条轴只列了权重绝对值最大的前 {terms} 项，完整的一组权重在载荷矩阵里"
)


@dataclass(frozen=True)
class PcaRun:
    """主成分分析运行的摘要数据。"""

    #: 参与降维的原始列名
    columns: tuple[str, ...]
    #: 生成的主成分列名
    made: tuple[str, ...]
    #: 各原始列的中心点
    mean: Sequence[float]
    #: 各主成分轴的载荷权重
    components: Sequence[Sequence[float]]
    #: 各主成分解释的方差比例
    explained: Sequence[float]
    #: 输出保留的总列数
    kept: int
    train_rows: int
    total_rows: int


def pca_blocks(run: PcaRun) -> tuple[ReportBlock, ...]:
    """生成主成分分析的全部结果报告块。Args: run。"""
    return (_pca_columns(run), _pca_structure(run), _pca_formula(run))


def _pca_columns(run: PcaRun) -> ReportBlock:
    """生成主成分列变更与方差覆盖说明块。Args: run。"""
    covered = _cumulative(run.explained, len(run.made) - 1)
    share = "" if covered is None else f"，合计解释掉原始方差的 {_pct(covered)}"
    block = columns_block(
        BlockAt(zone="step", title="压缩说明", port=PORT, tier=TIER_SMALL),
        ColumnChange(
            added=list(run.made),
            removed=list(run.columns),
            kept=run.kept,
            reason=(
                f"在 {run.train_rows} 行训练行上把 {len(run.columns)} 列"
                f"压成 {len(run.made)} 条主成分轴{share}"
            ),
        ),
    )
    return _hinted(block, (OPAQUE_NOTE, BLANK_NOTE))


def _pca_structure(run: PcaRun) -> ReportBlock:
    """生成解释方差比、累计曲线与载荷矩阵报告块。Args: run。"""
    rows = list(run.made[:MAX_LOADINGS])
    columns = list(run.columns[:MAX_LOADING_WIDTH])
    block = structure_block(
        BlockAt(
            zone="charts",
            title="解释方差与载荷",
            port=PORT,
            tier=TIER_LARGE,
            is_primary=True,
        ),
        ModelStructure(
            loadings=[_rounded(row) for row in run.components],
            explained=_rounded(run.explained),
        ),
    )
    is_cut = len(rows) < len(run.made) or len(columns) < len(run.columns)
    extra: dict[str, Any] = {
        "loading_rows": rows,
        "loading_columns": columns,
        "cumulative": _rounded(_running(run.explained[:MAX_EXPLAINED])),
        "is_loadings_cut": is_cut,
    }
    cut = CUT_NOTE.format(rows=len(rows), columns=len(columns))
    return _hinted(_with(block, extra), (cut,) if is_cut else ())


def _pca_formula(run: PcaRun) -> ReportBlock:
    """生成各主成分轴的线性组合报告块。Args: run。"""
    block = fits_block(
        BlockAt(
            zone="formula",
            title="主成分的线性组合",
            port=PORT,
            tier=TIER_SMALL,
        ),
        method="pca",
        train_rows=run.train_rows,
        total_rows=run.total_rows,
        by_column=[_axis_row(run, seat) for seat in range(len(run.made))],
    )
    is_cut = len(run.columns) > MAX_TERMS
    note = TERMS_NOTE.format(terms=MAX_TERMS)
    return _hinted(block, (note,) if is_cut else ())


def _axis_row(run: PcaRun, seat: int) -> Item:
    """构造单条主成分轴的公式表行数据。Args: run, seat。"""
    return {
        "key": run.made[seat],
        "params": {
            "explained": _ratio_at(run.explained, seat),
            "cumulative": _cumulative(run.explained, seat),
            "terms": _terms(run, seat),
            "terms_total": len(run.columns),
        },
        "skipped_reason": "",
    }


def _terms(run: PcaRun, seat: int) -> list[dict[str, Any]]:
    """提取单条主成分轴权重最大的前若干项。Args: run, seat。"""
    axis = run.components[seat] if seat < len(run.components) else ()
    ranked = sorted(
        (
            (key, float(axis[place]), _center(run.mean, place))
            for place, key in enumerate(run.columns)
            if place < len(axis)
        ),
        key=lambda item: (-abs(item[1]), item[0]),
    )
    return [
        {
            "key": key,
            "weight": round(weight, WEIGHT_DIGITS),
            "center": center,
        }
        for key, weight, center in ranked[:MAX_TERMS]
    ]


def _center(mean: Sequence[float], place: int) -> float | None:
    """读取指定位置的列中心点。Args: mean, place。"""
    if place >= len(mean):
        return None
    return round(float(mean[place]), WEIGHT_DIGITS)


def _ratio_at(explained: Sequence[float], seat: int) -> float | None:
    """读取指定主成分的解释方差比例。Args: explained, seat。"""
    if seat >= len(explained):
        return None
    return round(float(explained[seat]), WEIGHT_DIGITS)


def _cumulative(explained: Sequence[float], seat: int) -> float | None:
    """计算前若干条主成分的累计解释方差比例。Args: explained, seat。"""
    if seat < 0 or seat >= len(explained):
        return None
    total = sum(float(one) for one in explained[: seat + 1])
    return round(total, WEIGHT_DIGITS)


def _running(explained: Sequence[float]) -> list[float]:
    """计算解释方差的累计序列。Args: explained。"""
    total = 0.0
    made: list[float] = []
    for one in explained:
        total += float(one)
        made.append(total)
    return made


def _rounded(values: Sequence[float]) -> list[float]:
    """将序列数值四舍五入至固定小数位。Args: values。"""
    return [round(float(value), WEIGHT_DIGITS) for value in values]


def _pct(ratio: float) -> str:
    """将比例数值格式化为百分比文本。Args: ratio。"""
    return f"{ratio * 100:.1f}%"


def _with(block: ReportBlock, extra: Mapping[str, Any]) -> ReportBlock:
    """为报告块合并附加载荷字段。Args: block, extra。"""
    return replace(block, payload={**block.payload, **extra})


def _hinted(block: ReportBlock, notes: Sequence[str]) -> ReportBlock:
    """为报告块附加提示说明。Args: block, notes。"""
    return annotated(block, NOTE_HINT, notes)

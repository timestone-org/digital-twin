"""生成树回归步骤的拟合概况、结构指标与模型解释报告块。"""

from collections.abc import Sequence
from dataclasses import dataclass

from platform_server.apps.modeling.operators.estimators import TreeEnsemble
from platform_server.apps.modeling.operators.frame import (
    Frame,
    matrix_of,
    numbers_of,
)
from platform_server.apps.modeling.operators.modelstats import (
    TREE_DEPTH,
    Scores,
    pdp_curves,
    ranges_of,
    scores_of,
    tree_outline,
    with_hints,
)
from platform_server.apps.modeling.operators.reporting import (
    TIER_LARGE,
    TIER_SCALAR,
    BlockAt,
    Item,
    ModelStructure,
    Pdp,
    ReportBlock,
    Scale,
    breakdown_block,
    structure_block,
)

GBDT = "gbdt"  # 梯度提升树类型标识
OVERFIT_GAP = 0.2  # 过拟合提示的分数差阈值
UNRANKED = -1.0  # 缺失重要性时的默认排序分

GIST_LABEL = "在多少行多少列上拟合的，以及这一步给多少行打了分"  # 概况说明
SHAPE_LABEL = "这片树长成什么样，以及它在训练集与测试集上各得几分"  # 结构说明

CHANNEL_NOTE = (  # 二进制产物提示文案
    "拟合参数是一堆树对象，纯 JSON 表达不出来，所以它们封在二进制产物里而不在"
    "结果里——这不是「还没训出来」；也正因为没有系数，这一步写不出一行公式，"
    "下面那几张图就是这个模型能讲的全部"
)
GBDT_RATE_NOTE = (  # 学习率默认取值提示文案
    "学习率用的是 sklearn 的默认 0.1：这一步只传了棵数、深度与随机种子，"
    "这个参数你改不了也看不见"
)
UNLIMITED_DEPTH_NOTE = (  # 未限制树深提示文案
    "没有限深度：每棵树一直长到叶子纯为止，训练分必然贴着 1，"
    "它说明不了这个模型在没见过的数据上好不好"
)
OVERFIT_NOTE = (  # 过拟合告警文案
    "训练集 R² {train:.3f}、测试集 {test:.3f}，差了 {gap:.3f}："
    "这片树把训练数据背下来了，换一批新数据不会有这么准——限一下每棵树的深度"
    "或者少长几棵，再跑一次"
)
NO_EXTRAPOLATION_NOTE = (  # 不外推提示文案
    "树不外推：某一列的输入落在下面那张训练取值区间之外时，预测值恒等于边界上"
    "的叶值——既不报错，也不会跟着继续往上走"
)
PDP_NOTE = (  # 部分依赖含义提示文案
    "部分依赖是「只动这一列、其余按训练集原样」重算一遍的平均预测："
    "曲线两端一平，就是它不再往外走的地方"
)
# 部分依赖抽样数量提示文案
PDP_PICK_NOTE = "特征有 {total} 列，部分依赖只画重要性最高的那 {shown} 列"
TREE_SAMPLE_NOTE = (  # 代表树展示范围提示文案
    "下面那棵是这片集成里的第一棵，且只画到第 {depth} 层：整片有 {count} 棵，"
    "而一棵长满的树光节点就有两千个，画全了会把这一屏别的图挤没"
)


@dataclass(frozen=True)
class TreeTrained:
    """树回归拟合步骤的执行摘要。"""

    trees: TreeEnsemble
    train: Frame
    test: Frame
    keys: tuple[str, ...]
    target: str
    #: 测试集上的预测值
    predicted: list[float]
    #: 树模型类型标识
    kind: str
    #: 配置的最大深度，0 表示不限
    depth_configured: int


def tree_blocks(seen: TreeTrained) -> tuple[ReportBlock, ...]:
    """生成树回归步骤的结果报告块。Args: seen。"""
    rows = matrix_of(seen.train, seen.keys)
    ranked = _importance_items(seen)
    return (
        _gist_block(seen),
        _shape_block(seen, rows),
        _inside_block(seen, rows, ranked),
    )


def _gist_block(seen: TreeTrained) -> ReportBlock:
    """生成拟合概况报告块。Args: seen。"""
    items: list[Item] = [
        {"name": "训练行数", "value": seen.train.row_count},
        {"name": "特征列数", "value": len(seen.keys)},
        {"name": "打分行数", "value": seen.test.row_count},
    ]
    block = breakdown_block(
        BlockAt(zone="step", title="拟合概况", tier=TIER_SCALAR),
        Scale(label=GIST_LABEL),
        items,
    )
    return with_hints(block, _gist_notes(seen))


def _gist_notes(seen: TreeTrained) -> tuple[str, ...]:
    """生成拟合概况提示列表。Args: seen。"""
    made = [CHANNEL_NOTE]
    if seen.kind == GBDT:
        made.append(GBDT_RATE_NOTE)
    return tuple(made)


def _shape_block(
    seen: TreeTrained, rows: Sequence[Sequence[float]]
) -> ReportBlock:
    """生成集成结构与训练测试得分报告块。Args: seen, rows。"""
    shape = seen.trees.shape
    train = _scored(seen.train, seen.target, seen.trees.predict(list(rows)))
    test = _scored(seen.test, seen.target, seen.predicted)
    items: list[Item] = [
        {"name": "树的棵数", "value": shape.count, "unit": "棵"},
        {"name": "最深几层", "value": shape.depth, "unit": "层"},
        {"name": "叶子总数", "value": shape.leaves, "unit": "个"},
        _score_item("训练集 R²", train.r2),
        _score_item("测试集 R²", test.r2),
    ]
    block = breakdown_block(
        BlockAt(zone="stats", title="集成结构与两侧拟合分", tier=TIER_SCALAR),
        Scale(label=SHAPE_LABEL),
        items,
    )
    return with_hints(block, _shape_notes(seen, train, test))


def _score_item(name: str, value: float | None) -> Item:
    """构造单项得分展示条目。Args: name, value。"""
    return {"name": name, "value": value, "score_kind": "r2"}


def _shape_notes(
    seen: TreeTrained, train: Scores, test: Scores
) -> tuple[str, ...]:
    """生成结构与过拟合相关提示。Args: seen, train, test。"""
    made: list[str] = []
    if seen.depth_configured == 0 and seen.kind != GBDT:
        made.append(UNLIMITED_DEPTH_NOTE)
    if train.r2 is None or test.r2 is None:
        return tuple(made)
    gap = train.r2 - test.r2
    if gap > OVERFIT_GAP:
        made.append(OVERFIT_NOTE.format(train=train.r2, test=test.r2, gap=gap))
    return tuple(made)


def _inside_block(
    seen: TreeTrained, rows: Sequence[Sequence[float]], ranked: list[Item]
) -> ReportBlock:
    """生成特征重要性、部分依赖与模型结构报告块。Args: seen, rows, ranked。"""
    structure = ModelStructure(
        importances=ranked,
        ranges=ranges_of(rows, seen.keys),
        tree=tree_outline(seen.trees.estimator, seen.keys),
        pdp=_pdp_of(seen, rows, [str(item["key"]) for item in ranked]),
    )
    block = structure_block(
        BlockAt(
            zone="charts",
            title="重要性、部分依赖与训练取值区间",
            tier=TIER_LARGE,
            is_primary=True,
        ),
        structure,
    )
    return with_hints(block, _inside_notes(seen, len(structure.pdp)))


def _inside_notes(seen: TreeTrained, shown: int) -> tuple[str, ...]:
    """生成模型内部结构展示的说明提示。Args: seen, shown。"""
    made = [NO_EXTRAPOLATION_NOTE, PDP_NOTE]
    total = len(seen.keys)
    if total > shown:
        made.append(PDP_PICK_NOTE.format(total=total, shown=shown))
    count = seen.trees.shape.count
    if count:
        made.append(TREE_SAMPLE_NOTE.format(depth=TREE_DEPTH, count=count))
    return tuple(made)


def _importance_items(seen: TreeTrained) -> list[Item]:
    """生成按重要性降序排列的特征条目。Args: seen。"""
    scores = seen.trees.importances
    paired = [
        (scores[seat] if seat < len(scores) else UNRANKED, key)
        for seat, key in enumerate(seen.keys)
    ]
    paired.sort(key=_by_score)
    return [{"key": key, "value": score} for score, key in paired]


def _by_score(pair: tuple[float, str]) -> float:
    """返回按分值降序排列的排序键。Args: pair。"""
    return -pair[0]


def _pdp_of(
    seen: TreeTrained, rows: Sequence[Sequence[float]], ranked: list[str]
) -> list[Pdp]:
    """按重要性顺序生成部分依赖曲线。Args: seen, rows, ranked。"""
    order = [seen.keys.index(key) for key in ranked]

    def predict(probe: list[list[float]]) -> Sequence[float]:
        """按训练列序恢复探测输入并预测。Args: probe。"""
        return seen.trees.predict([_restored(row, order) for row in probe])

    shuffled = [[row[seat] for seat in order] for row in rows]
    return pdp_curves(predict, shuffled, ranked)


def _restored(row: Sequence[float], order: Sequence[int]) -> list[float]:
    """将重排后的单行恢复为原始列序。Args: row, order。"""
    made = [0.0] * len(order)
    for seat, origin in enumerate(order):
        made[origin] = row[seat]
    return made


def _scored(frame: Frame, target: str, guessed: Sequence[float]) -> Scores:
    """计算指定数据集上的拟合得分。Args: frame, target, guessed。"""
    truth = [value for value in numbers_of(frame, target) if value is not None]
    return scores_of(truth, list(guessed))

"""线性回归与逻辑回归的结果报告块构建能力。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from platform_server.apps.modeling.operators.evalstats import even_sample
from platform_server.apps.modeling.operators.frame import (
    Frame,
    matrix_of,
    numbers_of,
)
from platform_server.apps.modeling.operators.modelstats import (
    RankCheck,
    class_items,
    class_text,
    odds_ratio_of,
    rank_check_of,
    scores_of,
    sigmas_of,
    with_hints,
)
from platform_server.apps.modeling.operators.reporting import (
    MAX_CLOUD_POINTS,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    Cloud,
    Item,
    ModelStructure,
    ReportBlock,
    Scale,
    breakdown_block,
    fits_block,
    structure_block,
)

CONDITION_ALERT = 1e6  # 共线性条件数告警阈值
SIGMA_SPREAD_ALERT = 10.0  # 特征标准差跨度告警阈值
IMBALANCE_ALERT = 0.1  # 少数类占比失衡告警阈值
TWO_CLASSES = 2  # 二分类类别数量
CLOUD_DIGITS = 6  # 散点坐标有效数字位数

SCORE_LABEL = "训练集与测试集上各算一次：两边差得远就是过拟合"  # 拟合分对比标签
# 残差散点图副标题
RESIDUAL_LABEL = "横轴预测值、纵轴残差（真值 − 预测值）；点该均匀散在零线两侧"
# 真值对比散点图副标题
TRUTH_LABEL = "横轴预测值、纵轴真值；两轴同尺，点越贴对角线越准"
WEIGHT_LABEL = "每一列的系数，零线居中：正的往右、负的往左"  # 系数分布图副标题
# 秩与条件数说明
RANK_LABEL = "满不满秩、条件数多大——系数稳不稳定只有这两个数看得出来"
CLASS_LABEL = "训练集上每一类占多少行"  # 类别占比图副标题
LOGIT_LABEL = "判成正类的口径，以及这组系数收敛了没有"  # 逻辑回归摘要标签
# 常量列说明
FLAT_COLUMN_REASON = "训练集上这一列没有变化，它的系数与别的列不可比"

RESIDUAL_NOTE = (  # 残差分布说明文案
    "点在测试集上取，等距抽到 {points}/{rows} 行："
    "残差随预测值一起变大（喇叭口）是异方差，只有这张图看得出来；"
    "R² 与 RMSE 一个字都不说"
)
# 对角线说明文案
TRUTH_NOTE = "对角线是理想线：点整体压在线的一侧就是系统性高估或低估"
WEIGHT_SCALE_NOTE = (  # 系数尺度对比说明
    "条长按 β 的绝对值排，而 β 跟着各列的量纲走：上游没做标准化时它不是重要性，"
    "要比就看系数表里的可比贡献 |β·σ|"
)

DEFICIENT_NOTE = (  # 矩阵不满秩告警文案
    "设计矩阵不满秩（秩 {rank} < 列数 {columns}）：有列是别的列的线性组合，"
    "这时系数会剧烈摇摆、符号甚至整体翻过来，而 R² 照样很高"
)
CONDITION_NOTE = (  # 高条件数告警文案
    "条件数 {condition:.3g}：列之间高度相关，增删几行数据就能让系数变一个样"
)
SIGMA_NOTE = (  # 量纲差异告警文案
    "各列量纲差得远（σ 从 {low:.3g} 到 {high:.3g}）：按 |β| 排序会把单位小的"
    "列顶到最前，要比就比可比贡献 |β·σ|，或者先加一步标准化"
)
SIGMOID_NOTE = (  # Sigmoid 映射说明
    "系数不是直接加到预测值上：先算 z = β₀ + Σβⱼxⱼ，再过一层 sigmoid 得到概率，"
    "最后拿概率与阈值 {threshold:g} 比大小"
)
THRESHOLD_NOTE = (  # 分类阈值说明
    "判正类的阈值是 {threshold:g}：概率不小于它就判正类，"
    "而全部分类指标都只是这一个阈值上的切片——调低它换召回、调高换精确率"
)
DEFAULTS_NOTE = (  # 默认求解参数说明
    "penalty 与 solver 用的是 sklearn 的默认（L2 + lbfgs）："
    "这一步只传了截距开关与正则化强度 C"
)
PROBABILITY_NOTE = (  # 概率输出列说明
    "打分结果里每一行都带正类概率（列 y_proba）："
    "换个阈值不用重训，ROC / PR / 校准曲线要的也是它"
)
NOT_CONVERGED_NOTE = (  # 未收敛告警文案
    "迭代撞上了上限（{n_iter}/{max_iter}）：这组系数还没收敛，结果不可信，"
    "先加一步标准化再跑一次"
)
IMBALANCE_NOTE = (  # 类别不平衡告警文案
    "少数类只占 {share:.1%}，而阈值是 {threshold:g}：模型很可能全押多数类，"
    "而准确率照样好看"
)


@dataclass(frozen=True)
class Trained:
    """记录线性族模型拟合输入与系数结果。"""

    train: Frame
    test: Frame
    keys: tuple[str, ...]
    target: str
    predicted: list[float]
    coef: dict[str, float]
    intercept: float
    use_intercept: bool
    method: str


@dataclass(frozen=True)
class LogitTrained:
    """记录逻辑回归模型拟合结果与收敛信息。"""

    fit: Trained
    classes: list[float]
    n_iter: int | None
    max_iter: int
    threshold: float


def linear_blocks(seen: Trained) -> tuple[ReportBlock, ...]:
    """构建线性回归报告块集合。Args: seen。"""
    rows = matrix_of(seen.train, seen.keys)
    sigmas = sigmas_of(rows, seen.keys)
    check = rank_check_of(rows, use_intercept=seen.use_intercept)
    return (
        _gist_block(seen, check, sigmas),
        _coef_block(seen, sigmas),
        _score_block(seen, rows),
        *_chart_blocks(seen, sigmas),
    )


def _chart_blocks(
    seen: Trained, sigmas: Mapping[str, float]
) -> tuple[ReportBlock, ...]:
    """构建残差、真值对比与系数图表报告块。Args: seen, sigmas。"""
    pairs = even_sample(_pairs_of(seen), MAX_CLOUD_POINTS)
    made = [_weight_block(seen, sigmas)]
    if not pairs:
        return tuple(made)
    unit = seen.train.column_of(seen.target).unit
    residual = _cloud_block(
        "残差对预测值",
        Cloud(
            key="residual",
            name="残差",
            mode="residual",
            x_label=_axis_text("预测值", unit),
            y_label=_axis_text("残差", unit),
            points=[
                [_short(guess), _short(value - guess)] for guess, value in pairs
            ],
        ),
        RESIDUAL_LABEL,
        (RESIDUAL_NOTE.format(points=len(pairs), rows=seen.test.row_count),),
    )
    truth = _cloud_block(
        "真值对预测值",
        Cloud(
            key="truth",
            name="每一行",
            mode="pairs",
            x_label=_axis_text("预测值", unit),
            y_label=_axis_text("真值", unit),
            points=[[_short(guess), _short(value)] for guess, value in pairs],
        ),
        TRUTH_LABEL,
        (TRUTH_NOTE,),
    )
    return (residual, truth, *made)


def _short(value: float) -> float:
    """按配置有效数字位数舍入数值。Args: value。"""
    return float(f"{value:.{CLOUD_DIGITS}g}")


def _axis_text(name: str, unit: str) -> str:
    """拼接坐标轴名称与单位。Args: name, unit。"""
    return name if unit == "" else f"{name}（{unit}）"


def _pairs_of(seen: Trained) -> list[tuple[float, float]]:
    """提取测试集中预测值与非空真实值配对。Args: seen。"""
    truth = numbers_of(seen.test, seen.target)
    if len(truth) != len(seen.predicted):
        return []
    return [
        (guess, float(value))
        for value, guess in zip(truth, seen.predicted, strict=True)
        if value is not None
    ]


def _cloud_block(
    title: str, cloud: Cloud, caption: str, notes: Sequence[str]
) -> ReportBlock:
    """构建单张散点图报告块。Args: title, cloud, caption, notes。"""
    block = structure_block(
        BlockAt(zone="charts", title=title, tier=TIER_LARGE, is_primary=True),
        ModelStructure(clouds=(cloud,)),
    )
    return with_hints(block, (caption, *notes))


def _weight_block(seen: Trained, sigmas: Mapping[str, float]) -> ReportBlock:
    """构建各特征系数条形图报告块。Args: seen, sigmas。"""
    block = breakdown_block(
        BlockAt(
            zone="charts",
            title="每一列的系数",
            tier=TIER_SMALL,
            is_primary=False,
        ),
        Scale(label=WEIGHT_LABEL),
        [{"name": key, "value": seen.coef.get(key)} for key in seen.keys],
    )
    spread = [value for value in sigmas.values() if value > 0]
    hint = (
        (WEIGHT_SCALE_NOTE,)
        if spread and max(spread) > min(spread) * SIGMA_SPREAD_ALERT
        else ()
    )
    return with_hints(block, hint)


def logit_blocks(seen: LogitTrained) -> tuple[ReportBlock, ...]:
    """构建逻辑回归报告块集合。Args: seen。"""
    rows = matrix_of(seen.fit.train, seen.fit.keys)
    sigmas = sigmas_of(rows, seen.fit.keys)
    return (
        _logit_gist_block(seen),
        _odds_block(seen.fit, sigmas),
        _class_block(seen),
    )


def _gist_block(
    seen: Trained, check: RankCheck | None, sigmas: Mapping[str, float]
) -> ReportBlock:
    """构建拟合样本规模、秩与条件数概况块。Args: seen, check, sigmas。"""
    items: list[Item] = [
        {"name": "训练行数", "value": seen.train.row_count},
        {"name": "特征列数", "value": len(seen.keys)},
        {
            "name": "设计矩阵的秩",
            "value": None if check is None else check.rank,
        },
        {
            "name": "条件数",
            "value": None if check is None else check.condition,
        },
    ]
    block = breakdown_block(
        BlockAt(zone="step", title="拟合概况", tier=TIER_SCALAR),
        Scale(label=RANK_LABEL),
        items,
    )
    return with_hints(block, _gist_notes(check, sigmas))


def _gist_notes(
    check: RankCheck | None, sigmas: Mapping[str, float]
) -> tuple[str, ...]:
    """生成共线性与量纲差异提示文案。Args: check, sigmas。"""
    made: list[str] = []
    if check is not None and check.is_deficient:
        made.append(
            DEFICIENT_NOTE.format(rank=check.rank, columns=check.columns)
        )
    if (
        check is not None
        and check.condition is not None
        and check.condition > CONDITION_ALERT
    ):
        made.append(CONDITION_NOTE.format(condition=check.condition))
    spread = [value for value in sigmas.values() if value > 0]
    if spread and max(spread) > min(spread) * SIGMA_SPREAD_ALERT:
        made.append(SIGMA_NOTE.format(low=min(spread), high=max(spread)))
    return tuple(made)


def _coef_block(seen: Trained, sigmas: Mapping[str, float]) -> ReportBlock:
    """构建系数与可比贡献表报告块。Args: seen, sigmas。"""
    return fits_block(
        BlockAt(zone="formula", title="系数与可比贡献", tier=TIER_SMALL),
        method=seen.method,
        train_rows=seen.train.row_count,
        total_rows=seen.train.row_count + seen.test.row_count,
        by_column=[
            _coef_item(key, seen.coef.get(key), sigmas.get(key))
            for key in seen.keys
        ],
    )


def _coef_item(key: str, coef: float | None, sigma: float | None) -> Item:
    """构建单列系数表条目。Args: key, coef, sigma。"""
    scaled = None if coef is None or sigma is None else abs(coef) * sigma
    return {
        "key": key,
        "params": {"coef": coef, "sigma": sigma, "contribution": scaled},
        "skipped_reason": FLAT_COLUMN_REASON if sigma == 0 else "",
    }


def _score_block(seen: Trained, rows: Sequence[Sequence[float]]) -> ReportBlock:
    """构建训练集与测试集拟合指标对比块。Args: seen, rows。"""
    train = scores_of(_target_of(seen.train, seen.target), _guessed(seen, rows))
    test = scores_of(_target_of(seen.test, seen.target), seen.predicted)
    unit = seen.train.column_of(seen.target).unit
    return breakdown_block(
        BlockAt(zone="stats", title="训练分与测试分", tier=TIER_SCALAR),
        Scale(label=SCORE_LABEL),
        (
            _score_item("训练 R²", "r2", train.r2, unit=""),
            _score_item("测试 R²", "r2", test.r2, unit=""),
            _score_item("训练 RMSE", "rmse", train.rmse, unit=unit),
            _score_item("测试 RMSE", "rmse", test.rmse, unit=unit),
        ),
    )


def _score_item(name: str, key: str, value: float | None, *, unit: str) -> Item:
    """构建单个拟合评分指标卡片项。Args: name, key, value, unit。"""
    return {
        "name": name,
        "key": key,
        "unit": unit,
        "score_kind": key,
        "value": value,
    }


def _logit_gist_block(seen: LogitTrained) -> ReportBlock:
    """构建逻辑回归判别口径与收敛概况块。Args: seen。"""
    items: list[Item] = [
        {"name": "训练行数", "value": seen.fit.train.row_count},
        {"name": "特征列数", "value": len(seen.fit.keys)},
        {"name": "迭代轮数", "value": seen.n_iter},
        {"name": "迭代上限", "value": seen.max_iter},
    ]
    block = breakdown_block(
        BlockAt(zone="step", title="判别口径与收敛", tier=TIER_SCALAR),
        Scale(label=_positive_label(seen)),
        items,
    )
    return with_hints(block, _logit_notes(seen))


def _positive_label(seen: LogitTrained) -> str:
    """生成二分类正负类判定标签文案。Args: seen。"""
    if len(seen.classes) < TWO_CLASSES:
        return LOGIT_LABEL
    return (
        f"{LOGIT_LABEL}；正类是「{class_text(seen.classes[-1])}」，"
        f"另一类是「{class_text(seen.classes[0])}」"
    )


def _logit_notes(seen: LogitTrained) -> tuple[str, ...]:
    """生成逻辑回归解释与告警提示文案。Args: seen。"""
    made = [
        SIGMOID_NOTE.format(threshold=seen.threshold),
        THRESHOLD_NOTE.format(threshold=seen.threshold),
        DEFAULTS_NOTE,
        PROBABILITY_NOTE,
    ]
    if seen.n_iter is not None and seen.n_iter >= seen.max_iter:
        made.append(
            NOT_CONVERGED_NOTE.format(
                n_iter=seen.n_iter, max_iter=seen.max_iter
            )
        )
    share = _minority_share(seen)
    if share is not None and share < IMBALANCE_ALERT:
        made.append(
            IMBALANCE_NOTE.format(share=share, threshold=seen.threshold)
        )
    return tuple(made)


def _minority_share(seen: LogitTrained) -> float | None:
    """计算训练集少数类样本占比。Args: seen。"""
    values = _target_of(seen.fit.train, seen.fit.target)
    if not values or not seen.classes:
        return None
    counts = [
        sum(1 for value in values if value == one) for one in seen.classes
    ]
    return min(counts) / len(values)


def _odds_block(seen: Trained, sigmas: Mapping[str, float]) -> ReportBlock:
    """构建逻辑回归系数与几率比表报告块。Args: seen, sigmas。"""
    return fits_block(
        BlockAt(zone="formula", title="系数与几率比", tier=TIER_SMALL),
        method=seen.method,
        train_rows=seen.train.row_count,
        total_rows=seen.train.row_count + seen.test.row_count,
        by_column=[
            _odds_item(key, seen.coef.get(key), sigmas.get(key))
            for key in seen.keys
        ],
    )


def _odds_item(key: str, coef: float | None, sigma: float | None) -> Item:
    """构建单列几率比表条目。Args: key, coef, sigma。"""
    return {
        "key": key,
        "params": {
            "coef": coef,
            "sigma": sigma,
            "odds_ratio": None if coef is None else odds_ratio_of(coef),
        },
        "skipped_reason": FLAT_COLUMN_REASON if sigma == 0 else "",
    }


def _class_block(seen: LogitTrained) -> ReportBlock:
    """构建训练集类别分布报告块。Args: seen。"""
    return breakdown_block(
        BlockAt(
            zone="charts",
            title="训练集类目占比",
            tier=TIER_SMALL,
            is_primary=True,
        ),
        Scale(label=CLASS_LABEL, unit="行"),
        class_items(_target_of(seen.fit.train, seen.fit.target), seen.classes),
    )


def _guessed(seen: Trained, rows: Sequence[Sequence[float]]) -> list[float]:
    """计算特征矩阵上的线性预测值。Args: seen, rows。"""
    return [
        seen.intercept
        + sum(
            seen.coef.get(key, 0.0) * value
            for key, value in zip(seen.keys, row, strict=True)
        )
        for row in rows
    ]


def _target_of(frame: Frame, key: str) -> list[float]:
    """提取目标列数值列表。Args: frame, key。"""
    return [float(value or 0.0) for value in numbers_of(frame, key)]

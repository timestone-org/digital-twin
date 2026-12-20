"""提供训练测试切分算子以及模型任务与打分帧公共定义。"""

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
    column_field,
)
from platform_server.apps.modeling.operators.evaluation_samples import (
    identify_holdout,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    ROLE_TARGET,
    SPLIT_METHODS,
    SPLIT_RANDOM,
    SPLIT_TIME_ORDER,
    Frame,
    FrameColumn,
    frame_input,
    null_ratio_of,
    numbers_of,
    select_rows,
    split_row_indices,
    with_roles,
)
from platform_server.apps.modeling.operators.modelstats import (
    with_hints,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    MAX_ITEMS,
    TIER_LARGE,
    TIER_SCALAR,
    TIER_SMALL,
    BlockAt,
    Item,
    ReportBlock,
    RowCounts,
    Scale,
    TimeAxis,
    axis_block,
    bins_block,
    breakdown_block,
    rows_block,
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

TRAIN_SERIES = "训练集"  # 训练集系列名称
TEST_SERIES = "测试集"  # 测试集系列名称
TONE_TRAIN = "primary"  # 训练集时间段样式
TONE_TEST = "secondary"  # 测试集时间段样式
TONE_SHUFFLED = "shuffled"  # 随机划分时间段样式
RATIO_TOLERANCE = 0.005  # 测试比例偏差提示阈值

SAME_PROVENANCE_NOTE = (  # 同源说明文案
    "两路来自同一次取数，切分不改出处：下面两个端口的出处一字不差"
)
RATIO_NOTE = (  # 实际划分比例说明文案
    "配的是 {configured:.1%}，而向下取整并至少留一行之后，实际切给测试集的是 "
    "{rows} 行、占 {actual:.1%}"
)
RANDOM_LEAK_NOTE = (  # 随机划分泄漏提示文案
    "随机切分把两段在时间上完全混在一起：靠后的行会进训练集，"
    "指标会虚高而上线之后崩"
)
# 缺失时间索引提示文案
NO_INDEX_NOTE = "这份数据没有时间索引，看不出测试段是不是真的在训练段之后"
# 时间重叠提示文案
OVERLAP_NOTE = "测试段的起点早于训练段的终点，两段在时间上有重叠"
# 时序有序提示文案
ORDERED_NOTE = "测试段整段在训练段之后，最早的一行是 {since}"
TARGET_LABEL = (  # 目标分布图说明文案
    "使用相同坐标轴比较训练集与测试集的目标值分布，差异较大时请检查划分方式。"
)
NULL_LABEL = (  # 空值率对比图说明文案
    "请关注训练集与测试集空值率差异较大的列，并核实预测时能否获取相应数据。"
)

TASK_REGRESSION = "regression"  # 回归任务标识
TASK_CLASSIFICATION = "classification"  # 分类任务标识
SCORED_TRUE = "y_true"  # 打分帧真实值列名
SCORED_PRED = "y_pred"  # 打分帧预测值列名
SCORED_PROBA = "y_proba"  # 打分帧正类概率列名

type SplitMethod = Literal["time_order", "random"]


class SplitDatasetConfig(OperatorConfig):
    """训练测试切分算子的配置参数。"""

    target_column: str = column_field(
        title="目标列", description="请选择实际观测值所在列"
    )
    method: SplitMethod = Field(
        default=SPLIT_TIME_ORDER,
        title="切分方式",
        description=(
            "time_order=按时间顺序划分，末段用于测试；"
            "random=随机划分；"
            "时序数据随机划分可能导致训练集包含未来数据"
        ),
    )
    test_ratio: float = Field(default=0.2, gt=0.0, lt=1.0, title="测试集比例")
    random_state: int = Field(
        default=42,
        ge=0,
        title="随机种子",
        description="仅随机划分时生效",
        json_schema_extra={"x-dt-visible-when": {"method": ["random"]}},
    )
    min_test_rows: int = Field(
        default=1,
        ge=1,
        title="测试集最少行数",
        description="测试集行数低于此值时停止训练并提示错误",
    )


@register_operator
class SplitDataset(OperatorBase):
    """划分训练集与测试集并标注目标列角色。"""

    CODE = "split_dataset"  # 算子编码
    NAME = "训练测试切分"  # 算子显示名
    # 算子描述
    DESCRIPTION = "按时序或随机切出训练集与测试集，并指定要预测的目标列"
    CATEGORY = "model"  # 算子分类
    ICON = "layers"  # 算子图标
    CONFIG_MODEL = SplitDatasetConfig  # 参数模型
    # 输入端口定义
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    OUTPUTS = (  # 输出端口定义
        PortSpec(name="train", contract=CONTRACT_FRAME, label="训练集"),
        PortSpec(name="test", contract=CONTRACT_FRAME, label="测试集"),
    )
    ENABLED_IN_SERVING = False  # 推理阶段不执行数据切分
    CHANGES_ROW_COUNT = True  # 是否改变输出行数
    PROVIDES_SPLIT_PLAN = True  # 是否向上游提供切分计划

    def __init__(self, config: OperatorConfig) -> None:
        """初始化切分算子实例。Args: config。"""
        super().__init__(config)
        self._split: _Split | None = None

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """执行训练测试切分并标记列角色。Args: inputs。"""
        config = _split_config(self.config)
        frame = with_roles(
            frame_input(inputs, "frame"), target_key=config.target_column
        )
        if frame.column_of(config.target_column).dtype != DTYPE_NUMBER:
            raise OperatorError("目标列必须是数值列")
        train, test = split_row_indices(
            frame.row_count,
            method=config.method,
            test_ratio=config.test_ratio,
            random_state=config.random_state,
        )
        _check_test_rows(config, test_rows=len(test), row_count=frame.row_count)
        made = {
            "train": select_rows(frame, sorted(train)),
            "test": select_rows(frame, sorted(test)),
        }
        self._split = _Split(
            source=frame, train=made["train"], test=made["test"]
        )
        return made

    def report(self) -> tuple[ReportBlock, ...]:
        """生成切分结果报告块集合。"""
        split = self._split
        if split is None:
            return ()
        config = _split_config(self.config)
        return (
            _counts_block(split, config),
            *_span_blocks(split, config, self.tz_offset_minutes),
            *_target_blocks(split, config),
            *_null_blocks(split),
        )


@dataclass(frozen=True)
class _Split:
    """记录单次数据切分的源数据及结果帧。"""

    source: Frame
    train: Frame
    test: Frame


def _counts_block(split: _Split, config: SplitDatasetConfig) -> ReportBlock:
    """构建样本划分数量统计报告块。Args: split, config。"""
    whole = split.source.row_count
    test_rows = split.test.row_count
    made = rows_block(
        BlockAt(zone="step", title="样本划分统计", tier=TIER_SCALAR),
        RowCounts(
            before=whole,
            after=whole,
            ratio_configured=config.test_ratio,
            ratio_actual=ratio_of(test_rows, whole),
        ),
        funnel=funnel_of(
            (
                Stage("切分前", whole, "行"),
                Stage(TRAIN_SERIES, split.train.row_count, "行"),
                Stage(TEST_SERIES, test_rows, "行"),
            )
        ),
    )
    return with_hints(made, _counts_notes(split, config))


def _counts_notes(split: _Split, config: SplitDatasetConfig) -> tuple[str, ...]:
    """生成划分来源与比例偏差说明文案。Args: split, config。"""
    made = [SAME_PROVENANCE_NOTE]
    actual = ratio_of(split.test.row_count, split.source.row_count)
    if actual is not None and abs(actual - config.test_ratio) > RATIO_TOLERANCE:
        made.append(
            RATIO_NOTE.format(
                configured=config.test_ratio,
                rows=split.test.row_count,
                actual=actual,
            )
        )
    if not split.source.index:
        made.append(NO_INDEX_NOTE)
    return tuple(made)


def _span_blocks(
    split: _Split, config: SplitDatasetConfig, tz_offset_minutes: int
) -> tuple[ReportBlock, ...]:
    """构建训练与测试时间跨度报告块。Args: split, config, tz_offset_minutes。"""
    index = split.source.index
    if not index:
        return ()
    span = axis_span(index)
    made = axis_block(
        BlockAt(
            zone="charts",
            title="训练集与测试集时间跨度",
            tier=TIER_LARGE,
            is_primary=True,
        ),
        TimeAxis(
            tz_offset_minutes=tz_offset_minutes,
            actual_since=moment_text(min(index)),
            actual_until=moment_text(max(index)),
            occupancy=span.occupancy,
            gaps=span.gaps,
            segments=_segments(split, config),
        ),
    )
    return (with_hints(made, _span_notes(split, config)),)


def _segments(split: _Split, config: SplitDatasetConfig) -> tuple[Item, ...]:
    """生成训练与测试时间段定义。Args: split, config。"""
    is_shuffled = config.method == SPLIT_RANDOM
    sides = (
        (TRAIN_SERIES, split.train, TONE_TRAIN),
        (TEST_SERIES, split.test, TONE_TEST),
    )
    made: list[Item] = []
    for label, frame, tone in sides:
        edges = _span_of(frame)
        if edges is None:
            continue
        made.append(
            {
                "label": label,
                "tone": TONE_SHUFFLED if is_shuffled else tone,
                "since": edges[0],
                "until": edges[1],
                "since_text": moment_text(edges[0]),
                "until_text": moment_text(edges[1]),
                "rows": frame.row_count,
            }
        )
    return tuple(made)


def _span_notes(split: _Split, config: SplitDatasetConfig) -> tuple[str, ...]:
    """生成时间顺序与泄漏提示文案。Args: split, config。"""
    if config.method == SPLIT_RANDOM:
        return (RANDOM_LEAK_NOTE,)
    train = _span_of(split.train)
    test = _span_of(split.test)
    if train is None or test is None:
        return ()
    if test[0] <= train[1]:
        return (OVERLAP_NOTE,)
    return (ORDERED_NOTE.format(since=moment_text(test[0])),)


def _span_of(frame: Frame) -> tuple[int, int] | None:
    """获取数据帧时间索引的起止时间戳。Args: frame。"""
    index = frame.index
    return None if not index else (min(index), max(index))


def _target_blocks(
    split: _Split, config: SplitDatasetConfig
) -> tuple[ReportBlock, ...]:
    """构建目标列在训练集与测试集上的分布报告块。Args: split, config。"""
    key = config.target_column
    numbers = [
        value for value in numbers_of(split.source, key) if value is not None
    ]
    if not numbers:
        return ()
    low = min(numbers)
    high = max(numbers)
    made = bins_block(
        BlockAt(
            zone="charts",
            title=f"目标列「{key}」在两路上的分布",
            tier=TIER_SMALL,
            is_primary=False,
        ),
        (
            column_bins(
                TRAIN_SERIES,
                spread_of(numbers_of(split.train, key), low=low, high=high),
            ),
            column_bins(
                TEST_SERIES,
                spread_of(numbers_of(split.test, key), low=low, high=high),
            ),
        ),
    )
    return (with_hints(made, (TARGET_LABEL,)),)


def _null_blocks(split: _Split) -> tuple[ReportBlock, ...]:
    """构建各列空值率对比报告块。Args: split。"""
    items = _null_items(split)
    if not items:
        return ()
    made = breakdown_block(
        BlockAt(
            zone="charts",
            title="每列空值率：训练 / 测试",
            tier=TIER_SMALL,
            is_primary=False,
        ),
        Scale(label=NULL_LABEL),
        items,
    )
    return (made,)


def _null_items(split: _Split) -> list[Item]:
    """生成按空值率差异排序的列对比条目。Args: split。"""
    made: list[Item] = []
    for column in split.source.columns:
        before = null_ratio_of(split.train, column.key)
        after = null_ratio_of(split.test, column.key)
        if before <= 0 and after <= 0:
            continue
        made.append(
            {
                "name": column.key,
                "value": after,
                "before": before,
                "after": after,
            }
        )
    made.sort(key=_null_gap_of, reverse=True)
    return made[:MAX_ITEMS]


def _null_gap_of(item: Item) -> float:
    """计算单列在两侧空值率的绝对差值。Args: item。"""
    return abs(float(item["after"]) - float(item["before"]))


def scored_frame(
    test: Frame,
    target_key: str,
    predictions: list[float],
    *,
    train: Frame,
    task: str,
) -> Frame:
    """构造包含真实值、预测值及评估身份的打分帧。

    Args: test, target_key, predictions, train, task。
    """
    truth = numbers_of(test, target_key)
    if any(value is None for value in truth):
        raise OperatorError("测试集的目标列里有空值，无法与预测值对齐")
    actuals = [float(actual or 0.0) for actual in truth]
    rows = tuple(zip(actuals, predictions, strict=True))
    columns = (
        FrameColumn(key=SCORED_TRUE, name="真实值", dtype=DTYPE_NUMBER),
        FrameColumn(key=SCORED_PRED, name="预测值", dtype=DTYPE_NUMBER),
    )
    return Frame(
        columns=columns,
        rows=rows,
        index=test.index,
        index_name=test.index_name,
        provenance=test.provenance,
        evaluation_identity=identify_holdout(
            train, test, target_key, actuals, task
        ),
    )


def _check_test_rows(
    config: SplitDatasetConfig, *, test_rows: int, row_count: int
) -> None:
    """校验测试集行数满足最低要求。Args: config, test_rows, row_count。"""
    if test_rows >= config.min_test_rows:
        return
    raise OperatorError(
        f"测试集只切出 {test_rows} 行，少于要求的 {config.min_test_rows} 行："
        f"一共 {row_count} 行数据，按 {config.test_ratio:.0%} 的比例就这么多。"
        "请把取数的范围放宽，或把测试集比例调大"
    )


def single_target(frame: Frame) -> str:
    """获取数据帧中唯一的目标列名。Args: frame。"""
    keys = frame.keys_by_role(ROLE_TARGET)
    if len(keys) != 1:
        raise OperatorError("上游没有指定唯一的目标列，请先接一个切分算子")
    return keys[0]


def _split_config(config: OperatorConfig) -> SplitDatasetConfig:
    """获取已校验的切分配置。Args: config。"""
    if not isinstance(
        config, SplitDatasetConfig
    ):  # pragma: no cover  # 注册表保证参数类型
        raise OperatorError("切分拿到了不匹配的参数")
    return config


__all__ = [
    "SCORED_PRED",
    "SCORED_PROBA",
    "SCORED_TRUE",
    "SPLIT_METHODS",
    "TASK_REGRESSION",
    "SplitDataset",
]

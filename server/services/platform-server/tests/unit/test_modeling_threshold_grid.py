"""验证分类阈值网格默认档位与分类指标卡口径一致。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    registry,
)
from platform_server.apps.modeling.operators.evalcurves import GRID_POINTS
from platform_server.apps.modeling.operators.frame import ROLE_TARGET
from platform_server.apps.modeling.operators.reporting import ReportBlock

HOUR_MS = 3_600_000  # 单小时毫秒数
ROWS = 160  # 触发阈值网格抽样的样本行数
CUT = 5.9  # 判定超标的特征阈值
FLIPPED = frozenset({31, 77, 101, 133})  # 标签取反的行索引集合
SCORING_THRESHOLD = 0.5  # 逻辑回归打分阈值


def label_of(seat: int) -> float:
    """返回指定行索引的样本标签。Args: seat。"""
    high = seat / 10.0 > CUT
    return float(not high) if seat in FLIPPED else float(high)


def trained() -> Frame:
    """构造用于训练与打分的二分类样本数据帧。"""
    return Frame(
        columns=(
            FrameColumn(key="温度", name="温度", dtype="number"),
            FrameColumn(
                key="是否超标",
                name="是否超标",
                dtype="number",
                role=ROLE_TARGET,
            ),
        ),
        rows=tuple((seat / 10.0, label_of(seat)) for seat in range(ROWS)),
        index=tuple(seat * HOUR_MS for seat in range(ROWS)),
    )


def scored() -> Frame:
    """执行逻辑回归并返回带概率列的打分数据帧。"""
    model, _ = registry.build(
        "logistic_regression", {"positive_threshold": SCORING_THRESHOLD}
    )
    model.bind_runtime(tz_offset_minutes=480, split_plan=None)
    made = model.run({"train": trained(), "test": trained()})["scored"]
    assert isinstance(made, Frame)
    return made


def reported(frame: Frame) -> tuple[ReportBlock, ...]:
    """执行分类评估并返回报告块元组。Args: frame。"""
    operator, _ = registry.build("classification_metrics", {})
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run({"scored": frame})
    return operator.report()


def block_of(blocks: tuple[ReportBlock, ...], title: str) -> ReportBlock:
    """按标题从报告块元组中查找目标块。Args: blocks, title。"""
    for block in blocks:
        if block.title == title:
            return block
    raise AssertionError(f"讲解里没有「{title}」这一块")


def items_of(blocks: tuple[ReportBlock, ...], title: str) -> list[Any]:
    """提取指定报告块载荷中的条目列表。Args: blocks, title。"""
    payload: list[Any] = block_of(blocks, title).payload["items"]
    return payload


def marked_tick(blocks: tuple[ReportBlock, ...]) -> dict[str, Any]:
    """查找阈值网格中基准阈值对应的刻度项。Args: blocks。"""
    baseline = block_of(blocks, "阈值网格").payload["baseline"]
    for point in items_of(blocks, "阈值网格"):
        if point["threshold"] == baseline:
            return point
    raise AssertionError(f"网格上没有打分那一档 {baseline}，滑杆只能就近站")


def scoring_cells(frame: Frame) -> tuple[int, int, int, int]:
    """独立统计打分帧的混淆矩阵四格计数。Args: frame。"""
    pairs = [(row[0] == 1.0, row[1] == 1.0) for row in frame.rows]
    return (
        sum(1 for actual, guess in pairs if actual and guess),
        sum(1 for actual, guess in pairs if not actual and guess),
        sum(1 for actual, guess in pairs if not actual and not guess),
        sum(1 for actual, guess in pairs if actual and not guess),
    )


def test_the_fixture_has_more_distinct_probabilities_than_ticks() -> None:
    """验证样本不同概率数量大于网格档数上限以触发抽样。"""
    frame = scored()
    assert len({row[2] for row in frame.rows}) == ROWS
    assert ROWS > GRID_POINTS


def test_the_sampled_grid_still_carries_the_scoring_tick() -> None:
    """验证抽样后的阈值网格仍保留打分基准档且不超上限。"""
    blocks = reported(scored())
    assert len(items_of(blocks, "阈值网格")) == GRID_POINTS
    assert marked_tick(blocks)["threshold"] == pytest.approx(
        block_of(blocks, "阈值网格").payload["baseline"]
    )


def test_the_default_tick_is_the_one_the_metrics_card_stands_on() -> None:
    """验证默认刻度档位的混淆矩阵与打分帧统计完全一致。"""
    frame = scored()
    point = marked_tick(reported(frame))
    four = (point["tp"], point["fp"], point["tn"], point["fn"])
    assert four == scoring_cells(frame)


def test_the_default_tick_prints_the_same_four_ratios_as_the_card() -> None:
    """验证默认刻度档位对应的四项分类指标与指标卡一致。"""
    blocks = reported(scored())
    point = marked_tick(blocks)
    card = {item["key"]: item["value"] for item in items_of(blocks, "分类指标")}
    total = point["tp"] + point["fp"] + point["tn"] + point["fn"]
    guessed = point["tp"] + point["fp"]
    real = point["tp"] + point["fn"]
    assert (point["tp"] + point["tn"]) / total == pytest.approx(
        card["accuracy"]
    )
    assert point["tp"] / guessed == pytest.approx(card["precision"])
    assert point["tp"] / real == pytest.approx(card["recall"])
    assert point["value"] == pytest.approx(card["f1"])

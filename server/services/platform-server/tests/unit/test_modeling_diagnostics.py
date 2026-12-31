"""验证残差统计、置换特征重要性与模型重建预测一致性。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    MetricsPayload,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.frame import (
    ROLE_FEATURE,
    ROLE_TARGET,
)
from platform_server.apps.modeling.operators.payloads import ModelPayload
from platform_server.apps.modeling.operators.reporting import ReportBlock

STRONG = "有用的列"  # 与目标线性相关的测试特征列名
NOISE = "没用的列"  # 与目标无关的噪声测试特征列名
TARGET = "能耗"  # 测试目标列名
ROWS = 40  # 默认训练样本行数


def _training(scale: float = 1.0) -> Frame:
    """构造仅由目标相关列驱动的回归训练帧。Args: scale（相关列缩放倍数）。"""
    rows = tuple(
        (
            float(index) * scale,
            float((index * 7) % 5),
            float(index) * 3.0 + 10.0,
        )
        for index in range(ROWS)
    )
    return Frame(
        columns=(
            FrameColumn(
                key=STRONG, name=STRONG, dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key=NOISE, name=NOISE, dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key=TARGET, name=TARGET, dtype="number", role=ROLE_TARGET
            ),
        ),
        rows=rows,
    )


def _scored(rows: list[tuple[float, float]]) -> Frame:
    """构造包含真实值与预测值的打分帧。Args: rows。"""
    return Frame(
        columns=(
            FrameColumn(key="y_true", name="真实", dtype="number"),
            FrameColumn(key="y_pred", name="预测", dtype="number"),
        ),
        rows=tuple(rows),
    )


def _model_of(frame: Frame) -> ModelPayload:
    """在指定数据帧上训练线性回归并返回模型载荷。Args: frame。"""
    operator, _ = registry.build("linear_regression", {})
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    payload = operator.run({"train": frame, "test": frame})["model"]
    assert isinstance(payload, ModelPayload)
    return payload


def _importance(frame: Frame, **config: Any) -> dict[str, float | None]:
    """执行特征重要性评估并返回按列名映射的得分。Args: frame, config。"""
    operator, _ = registry.build("feature_importance", config)
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    payload = operator.run({"model": _model_of(frame), "test": frame})[
        "metrics"
    ]
    assert isinstance(payload, MetricsPayload)
    assert payload.metrics == {}
    ranking = _block_of(operator.report(), "特征重要性")
    items: list[dict[str, Any]] = ranking.payload["items"]
    return {str(item["name"]): item["value"] for item in items}


def _block_of(blocks: tuple[ReportBlock, ...], title: str) -> ReportBlock:
    """按标题查找报告块。Args: blocks, title。"""
    for block in blocks:
        if block.title == title:
            return block
    raise AssertionError(f"讲解里没有「{title}」这一块")


def _residuals(scored: Frame) -> MetricsPayload:
    """执行残差分析算子并返回指标载荷。Args: scored。"""
    operator, _ = registry.build("residual_analysis", {})
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    payload = operator.run({"scored": scored})["metrics"]
    assert isinstance(payload, MetricsPayload)
    return payload


def test_the_column_that_drives_the_target_scores_higher() -> None:
    """验证驱动目标的特征列置换重要性高于噪声列。"""
    found = _importance(_training())
    strong = found[STRONG]
    noise = found[NOISE]
    assert strong is not None
    assert noise is not None
    assert strong > noise


def test_importance_does_not_move_with_the_unit() -> None:
    """验证缩放特征列量纲后重要性排序保持不变。"""
    found = _importance(_training(scale=1000.0))
    strong = found[STRONG]
    noise = found[NOISE]
    assert strong is not None
    assert noise is not None
    assert strong > noise


def test_the_same_seed_gives_the_same_numbers() -> None:
    """验证固定随机种子时特征重要性结果可复现。"""
    frame = _training()
    assert _importance(frame, random_state=7) == _importance(
        frame, random_state=7
    )


def test_a_target_that_never_changes_is_refused() -> None:
    """验证常量目标列会触发特征重要性校验异常。"""
    flat = Frame(
        columns=(
            FrameColumn(
                key=STRONG, name=STRONG, dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key=TARGET, name=TARGET, dtype="number", role=ROLE_TARGET
            ),
        ),
        rows=tuple((float(index), 5.0) for index in range(10)),
    )
    with pytest.raises(OperatorError, match="没有变化"):
        _importance(flat)


def test_a_biased_model_shows_it_in_the_residual_mean() -> None:
    """验证恒定偏差会在残差均值与标准差中准确体现。"""
    payload = _residuals(_scored([(1.0, 3.0), (2.0, 4.0), (3.0, 5.0)]))
    assert payload.metrics["residual_mean"] == pytest.approx(-2.0)
    assert payload.metrics["residual_std"] == pytest.approx(0.0)


def test_the_residual_spread_and_tail_are_reported() -> None:
    """验证残差分析输出标准差、最大绝对残差与分布分箱。"""
    payload = _residuals(_scored([(0.0, 0.0), (0.0, 1.0), (0.0, -5.0)]))
    assert payload.metrics["residual_max_abs"] == pytest.approx(5.0)
    assert payload.metrics["residual_std"] is not None
    assert payload.residual_bins


def test_the_rebuilt_model_predicts_what_the_trained_one_did() -> None:
    """验证按模型载荷重建的模型与训练模型预测结果一致。"""
    frame = _training()
    payload = _model_of(frame)
    rebuilt, _ = registry.build(payload.algo, dict(payload.hyper_params))
    rebuilt.bind_runtime(tz_offset_minutes=0, split_plan=None)
    rebuilt.load_fitted(dict(payload.fitted))
    trained, _ = registry.build("linear_regression", {})
    trained.bind_runtime(tz_offset_minutes=0, split_plan=None)
    trained.run({"train": frame, "test": frame})
    assert rebuilt.predict_rows(frame) == trained.predict_rows(frame)

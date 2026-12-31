"""验证 PREDICT 公式的解析、求值与异常处理契约。"""

from datetime import UTC, datetime

import pytest

from platform_server.apps.dataset.formula import (
    AnalysisUnavailable,
    EvalContext,
    FormulaError,
    HistoryCache,
    build_externals,
    evaluate,
    parse_formula,
)

TZ = datetime.now(UTC).tzinfo  # 测试时区
KNOWN = {"温度", "负荷", "能耗"}  # 已知列名集合
ROW_TS = datetime(2026, 1, 5, 1, 0, tzinfo=UTC)  # 示例行时刻


class TwiceSum:
    """将实参求和后乘以二的测试替身模型。"""

    def __init__(self) -> None:
        """初始化记录行时刻的属性。"""
        self.seen_at: datetime | None = None

    def predict(
        self, args: list[float | None], at: datetime | None = None
    ) -> float | None:
        """计算实参求和的两倍并记录行时刻。Args: args, at。"""
        self.seen_at = at
        if any(item is None for item in args):
            return None
        return 2 * sum(item or 0.0 for item in args)


def context_of(
    source: str, values: dict[str, object], models: dict[str, object]
) -> tuple[object, EvalContext]:
    """解析公式并构造求值上下文。Args: source, values, models。"""
    parsed = parse_formula(source, known_keys=KNOWN)
    cache = HistoryCache(tz=TZ)
    cache.models = models  # pyright: ignore[reportAttributeAccessIssue]
    return parsed, EvalContext(
        values=values,
        externals=build_externals(parsed.deps, cache, datetime.now(UTC)),
        row_ts=ROW_TS,
    )


def test_a_model_call_lands_in_its_own_dependency_bucket() -> None:
    """验证模型调用标识与实参分别归入对应依赖集合。"""
    parsed = parse_formula(
        "PREDICT('能耗预测', {温度}, {负荷})", known_keys=KNOWN
    )
    assert [ref.code for ref in parsed.deps.model] == ["能耗预测"]
    assert parsed.deps.same_row == {"温度", "负荷"}


def test_the_model_identifier_must_be_a_string_literal() -> None:
    """验证模型标识必须为字符串字面量。"""
    with pytest.raises(FormulaError):
        parse_formula("PREDICT({温度}, {负荷})", known_keys=KNOWN)


def test_a_bound_model_produces_a_number() -> None:
    """验证已绑定模型时公式正常返回预测数值。"""
    parsed, context = context_of(
        "PREDICT('能耗预测', {温度}, {负荷})",
        {"温度": 3.0, "负荷": 4.0},
        {"能耗预测": TwiceSum()},
    )
    assert evaluate(parsed, context) == pytest.approx(14.0)


def test_the_arguments_may_be_arbitrary_expressions() -> None:
    """验证模型实参支持任意行内表达式。"""
    parsed, context = context_of(
        "PREDICT('能耗预测', {温度} * 2, {负荷} + 1)",
        {"温度": 3.0, "负荷": 4.0},
        {"能耗预测": TwiceSum()},
    )
    assert evaluate(parsed, context) == pytest.approx(22.0)


def test_an_unbound_model_says_why() -> None:
    """验证引用未绑定模型时抛出明确错误。"""
    parsed, context = context_of("PREDICT('还没绑', {温度})", {"温度": 1.0}, {})
    with pytest.raises(FormulaError, match="模型未绑定"):
        evaluate(parsed, context)


def test_an_unavailable_model_passes_its_reason_through() -> None:
    """验证模型不可用时原样透传失败原因。"""
    parsed, context = context_of(
        "PREDICT('坏了的', {温度})",
        {"温度": 1.0},
        {"坏了的": AnalysisUnavailable(reason="模型版本不可上线")},
    )
    with pytest.raises(FormulaError, match="模型版本不可上线"):
        evaluate(parsed, context)


def test_a_model_may_return_nothing() -> None:
    """验证模型无法计算时允许返回空值。"""
    parsed, context = context_of(
        "PREDICT('能耗预测', {温度}, {负荷})",
        {"温度": 3.0, "负荷": None},
        {"能耗预测": TwiceSum()},
    )
    assert evaluate(parsed, context) is None


def test_the_result_can_be_used_in_arithmetic() -> None:
    """验证模型预测结果可继续参与算术运算。"""
    parsed, context = context_of(
        "PREDICT('能耗预测', {温度}) / 2 + 1",
        {"温度": 5.0},
        {"能耗预测": TwiceSum()},
    )
    assert evaluate(parsed, context) == pytest.approx(6.0)


def test_the_row_moment_reaches_the_model() -> None:
    """验证求值器将当前行时刻传递给模型。"""
    model = TwiceSum()
    parsed, context = context_of(
        "PREDICT('能耗预测', {温度})", {"温度": 1.0}, {"能耗预测": model}
    )
    evaluate(parsed, context)
    assert model.seen_at == ROW_TS

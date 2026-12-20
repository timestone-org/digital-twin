"""验证 PREDICT 批量预测收集、备忘命中与回退契约。"""

from datetime import UTC, datetime

from platform_server.apps.dataset.formula import (
    BatchAnalysisModel,
    EvalContext,
    HistoryCache,
    ModelMemo,
    build_externals,
    evaluate,
    parse_formula,
)

TZ = datetime.now(UTC).tzinfo  # 测试时区
KNOWN = {"温度", "负荷"}  # 已知列名集合
ROW_TS = datetime(2026, 1, 5, 1, 0, tzinfo=UTC)  # 示例行时刻
CODE = "能耗预测"  # 示例模型标识


class CountingModel:
    """记录单行与批量调用次数的测试替身模型。"""

    def __init__(self, *, should_batch: bool = True) -> None:
        """初始化调用计数与批量开关。Args: should_batch。"""
        self.single_calls = 0
        self.batch_calls = 0
        self._should_batch = should_batch

    @property
    def should_batch(self) -> bool:
        """返回该模型是否支持批量预测。"""
        return self._should_batch

    def predict(
        self, args: list[float | None], at: datetime | None = None
    ) -> float | None:
        """计算单行预测值并累加调用次数。Args: args, at。"""
        del at
        self.single_calls += 1
        if any(item is None for item in args):
            return None
        return 2 * sum(item or 0.0 for item in args)

    def predict_many(
        self, rows: list[tuple[list[float | None], datetime | None]]
    ) -> list[float | None]:
        """批量计算预测值并累加调用次数。Args: rows。"""
        self.batch_calls += 1
        return [self.predict(args, at) for args, at in rows]


def _evaluated(
    values: dict[str, object], memo: ModelMemo | None, model: CountingModel
) -> object:
    """按给定备忘状态执行单行预测求值。Args: values, memo, model。"""
    parsed = parse_formula(
        f"PREDICT('{CODE}', {{温度}}, {{负荷}})", known_keys=KNOWN
    )
    cache = HistoryCache(tz=TZ)
    cache.models = {CODE: model}  # pyright: ignore[reportAttributeAccessIssue]
    return evaluate(
        parsed,
        EvalContext(
            values=values,
            externals=build_externals(parsed.deps, cache, None),
            row_ts=ROW_TS,
            model_memo=memo,
        ),
    )


def test_a_counting_model_satisfies_the_batch_protocol() -> None:
    """验证测试替身模型满足批量预测协议。"""
    assert isinstance(CountingModel(), BatchAnalysisModel)


def test_the_collecting_phase_answers_nothing_and_records_the_call() -> None:
    """验证收集阶段返回空值并记录请求键。"""
    model = CountingModel()
    memo = ModelMemo()
    assert _evaluated({"温度": 25.0, "负荷": 4.0}, memo, model) is None
    assert memo.requests == [(CODE, (25.0, 4.0), ROW_TS)]
    assert model.single_calls == 0


def test_the_real_phase_reads_the_memo_without_calling_the_model() -> None:
    """验证求值阶段命中备忘时不重复调用模型。"""
    model = CountingModel()
    memo = ModelMemo(
        values={(CODE, (25.0, 4.0), ROW_TS): 58.0}, is_collecting=False
    )
    assert _evaluated({"温度": 25.0, "负荷": 4.0}, memo, model) == 58.0
    assert model.single_calls == 0


def test_a_miss_falls_back_to_a_live_prediction() -> None:
    """验证备忘未命中时回退至实时预测。"""
    model = CountingModel()
    memo = ModelMemo(is_collecting=False)
    assert _evaluated({"温度": 1.0, "负荷": 2.0}, memo, model) == 6.0
    assert model.single_calls == 1


def test_the_same_row_at_a_different_moment_is_a_different_key() -> None:
    """验证相同实参不同行时刻对应不同备忘键。"""
    model = CountingModel()
    memo = ModelMemo(
        values={(CODE, (25.0, 4.0), datetime(2026, 1, 6, tzinfo=UTC)): 999.0},
        is_collecting=False,
    )
    assert _evaluated({"温度": 25.0, "负荷": 4.0}, memo, model) == 58.0


def test_batching_and_not_batching_agree() -> None:
    """验证启用与关闭批量预测的计算结果一致。"""
    rows: list[dict[str, object]] = [
        {"温度": 20.0 + step, "负荷": 3.0} for step in range(5)
    ]
    plain = [_evaluated(row, None, CountingModel()) for row in rows]

    model = CountingModel()
    memo = ModelMemo()
    for row in rows:
        _evaluated(row, memo, model)
    memo.values = dict(
        zip(
            memo.requests,
            model.predict_many(
                [(list(key[1]), key[2]) for key in memo.requests]
            ),
            strict=True,
        )
    )
    memo.is_collecting = False
    assert [_evaluated(row, memo, model) for row in rows] == plain


def test_a_model_that_does_not_want_batching_says_so() -> None:
    """验证不支持批量的模型正确声明关闭状态。"""
    assert CountingModel(should_batch=False).should_batch is False


def test_no_memo_means_a_live_prediction_every_time() -> None:
    """验证未提供备忘时每次均执行实时预测。"""
    model = CountingModel()
    assert _evaluated({"温度": 1.0, "负荷": 2.0}, None, model) == 6.0
    assert model.single_calls == 1

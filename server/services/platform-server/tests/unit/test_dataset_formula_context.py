"""验证历史行预取值在窗口、跨行、整列与跨表取数场景下的边界契约。

重点验证空值与零值严格区分（见 docs/DATASET_DESIGN.md §5.5）。
"""

from datetime import UTC, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest

from platform_server.apps.dataset.formula import (
    EvalContext,
    ExternalsNotPrefetched,
    HistoryCache,
    RowSnapshot,
    WholeStats,
    build_externals,
    empty_cache,
    evaluate,
    parse_formula,
)
from platform_server.apps.dataset.formula import (
    context as formula_context,
)

NOW = datetime(2026, 3, 31, 12, 0, tzinfo=UTC)  # 用例基准时刻


def row(hours_ago: float, **values: object) -> RowSnapshot:
    """构造指定时间偏移的历史行快照。

    Args: hours_ago, values。
    """
    moment = datetime.fromtimestamp(NOW.timestamp() - hours_ago * 3600, tz=UTC)
    return RowSnapshot(ts=moment, values=dict(values))


def compute(source: str, cache: HistoryCache, **values: object) -> object:
    """基于历史缓存与当前行值计算公式结果。

    Args: source, cache, values。
    """
    parsed = parse_formula(source)
    current = RowSnapshot(ts=NOW, values=dict(values))
    externals = build_externals(parsed.deps, cache, current)
    return evaluate(
        parsed, EvalContext(values=dict(values), externals=externals)
    )


def window_cache(*rows: RowSnapshot, literal: str = "1h") -> HistoryCache:
    """构造仅包含指定窗口数据的历史缓存。

    Args: rows, literal。
    """
    return HistoryCache(tz=UTC, window_rows={literal: list(rows)})


def test_a_missing_prefetch_key_is_the_caller_s_fault_not_a_blank() -> None:
    """验证缺失预取键时抛出异常而非返回空值。"""
    parsed = parse_formula("PREV({a})")
    with pytest.raises(ExternalsNotPrefetched):
        evaluate(parsed, EvalContext(values={"a": 1}))


def test_a_prefetched_key_holding_none_is_a_legitimate_blank() -> None:
    """验证预取键值为空时按合法空值处理。"""
    cache = HistoryCache(tz=UTC)
    assert compute("PREV({a})", cache, a=1) is None


def test_prev_reads_the_row_before_this_one() -> None:
    """验证 PREV 读取紧邻的前一行数值。"""
    cache = HistoryCache(
        tz=UTC, prev_rows=[row(1, 表读数=90), row(2, 表读数=80)]
    )
    assert compute("{表读数} - PREV({表读数})", cache, 表读数=100) == 10.0


def test_prev_counts_back_the_number_of_steps_it_is_given() -> None:
    """验证 PREV 按指定步数回溯历史行。"""
    cache = HistoryCache(tz=UTC, prev_rows=[row(1, a=9), row(2, a=8)])
    assert compute("PREV({a}, 2)", cache, a=1) == 8


def test_prev_is_blank_when_there_are_not_enough_earlier_rows() -> None:
    """验证历史行不足时 PREV 返回空值。"""
    cache = HistoryCache(tz=UTC, prev_rows=[row(1, a=9)])
    assert compute("PREV({a}, 3)", cache, a=1) is None


def test_a_window_includes_the_current_row() -> None:
    """验证本表窗口聚合包含当前行数值。"""
    cache = window_cache(row(0.5, a=1))
    assert compute("SUM_OVER({a}, '1h')", cache, a=10) == 11.0


def test_the_current_row_joins_a_window_only_when_it_holds_that_value() -> None:
    """验证当前行仅在持有目标列值时加入本表窗口。"""
    cache = window_cache(row(0.5, 累计=1))
    assert compute("SUM_OVER({累计}, '1h')", cache) == 1.0


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("SUM_OVER({a}, '1h')", 6.0),
        ("AVG_OVER({a}, '1h')", 2.0),
        ("MIN_OVER({a}, '1h')", 1.0),
        ("MAX_OVER({a}, '1h')", 3.0),
        ("COUNT_OVER({a}, '1h')", 3.0),
        ("FIRST_OVER({a}, '1h')", 1),
        ("LAST_OVER({a}, '1h')", 3),
    ],
)
def test_the_window_family_aggregates_the_rows_in_the_window(
    source: str, expected: float
) -> None:
    """验证窗口聚合函数族正确汇总窗口内的行。

    Args: source, expected。
    """
    cache = window_cache(row(0.9, a=1), row(0.5, a=2), row(0.1, a=3))
    assert compute(source, cache) == expected


def test_a_window_aggregate_skips_blanks_and_dirty_values() -> None:
    """验证窗口聚合跳过空值与无效值。"""
    cache = window_cache(row(0.9, a=1), row(0.5, a="停机"), row(0.1, a=None))
    assert compute("SUM_OVER({a}, '1h')", cache) == 1.0
    assert compute("COUNT_OVER({a}, '1h')", cache) == 2.0


def test_an_empty_window_is_blank_for_every_aggregate_but_the_count() -> None:
    """验证空窗口下仅计数返回零，其余聚合返回空值。"""
    cache = window_cache()
    assert compute("SUM_OVER({a}, '1h')", cache) is None
    assert compute("AVG_OVER({a}, '1h')", cache) is None
    assert compute("MIN_OVER({a}, '1h')", cache) is None
    assert compute("MAX_OVER({a}, '1h')", cache) is None
    assert compute("FIRST_OVER({a}, '1h')", cache) is None
    assert compute("LAST_OVER({a}, '1h')", cache) is None
    assert compute("COUNT_OVER({a}, '1h')", cache) == 0.0


def test_all_zero_over_has_three_outcomes() -> None:
    """验证 ALL_ZERO_OVER 在全零、混合及空窗口下分别返回真、假和空。"""
    zeros = window_cache(row(0.9, a=0), row(0.5, a=0))
    mixed = window_cache(row(0.9, a=0), row(0.5, a=1))
    assert compute("ALL_ZERO_OVER({a}, '1h')", zeros) is True
    assert compute("ALL_ZERO_OVER({a}, '1h')", mixed) is False
    assert compute("ALL_ZERO_OVER({a}, '1h')", window_cache()) is None


def test_rows_outside_the_window_do_not_count() -> None:
    """验证窗口范围外的历史行不计入聚合。"""
    cache = window_cache(row(5, a=100), row(0.5, a=1))
    assert compute("SUM_OVER({a}, '1h')", cache) == 1.0


def test_a_rolling_window_leaves_out_rows_on_its_lower_bound() -> None:
    """验证滚动窗口排除恰好落在下界时刻的行。"""
    cache = window_cache(row(1, a=100), row(1, a=100), row(0.5, a=1))
    assert compute("SUM_OVER({a}, '1h')", cache) == 1.0


def test_a_rolling_window_takes_rows_stamped_at_the_current_moment() -> None:
    """验证滚动窗口包含时间戳等于当前时刻的行。"""
    cache = window_cache(row(0.5, a=1), row(0, a=2), row(0, a=4))
    assert compute("SUM_OVER({a}, '1h')", cache) == 7.0


def test_a_rolling_window_leaves_out_rows_after_the_current_moment() -> None:
    """验证滚动窗口排除晚于当前时刻的行。"""
    cache = window_cache(row(0.5, a=1), row(-0.5, a=100))
    assert compute("SUM_OVER({a}, '1h')", cache) == 1.0


def test_a_cross_table_window_shares_the_rolling_bounds() -> None:
    """验证跨表窗口与滚动窗口遵循相同的开闭边界。"""
    rows = [row(1, a=100), row(0.5, a=1), row(0, a=2), row(-0.5, a=100)]
    cache = HistoryCache(tz=UTC, external_rows={"src": rows})
    assert compute("SUM_OVER({src.a}, '1h')", cache) == 3.0


def today_cache(*rows: RowSnapshot) -> HistoryCache:
    """构造按东八区今日窗口切分的历史缓存。

    Args: rows。
    """
    return HistoryCache(
        tz=ZoneInfo("Asia/Shanghai"), window_rows={"today": list(rows)}
    )


def test_a_today_window_takes_rows_on_local_midnight() -> None:
    """验证今日窗口包含业务时区零点时刻的行。"""
    cache = today_cache(row(20, a=1), row(20, a=2), row(1, a=4))
    assert compute("SUM_OVER({a}, 'today')", cache) == 7.0


def test_a_today_window_leaves_out_rows_before_local_midnight() -> None:
    """验证今日窗口排除早于业务时区零点的行。"""
    cache = today_cache(row(20.5, a=100), row(1, a=4))
    assert compute("SUM_OVER({a}, 'today')", cache) == 4.0


def test_a_today_window_stops_at_the_current_moment() -> None:
    """验证今日窗口截止于当前时刻并排除未来行。"""
    cache = today_cache(row(1, a=4), row(0, a=2), row(-0.5, a=100))
    assert compute("SUM_OVER({a}, 'today')", cache) == 6.0


def test_the_whole_column_family_derives_from_one_set_of_statistics() -> None:
    """验证整列聚合函数族从同一份统计对象派生结果。"""
    stats = WholeStats(minimum=1.0, maximum=9.0, total=15.0, count=3)
    cache = HistoryCache(tz=UTC, whole_stats={"a": stats})
    assert compute("MIN_ALL({a})", cache) == 1.0
    assert compute("MAX_ALL({a})", cache) == 9.0
    assert compute("SUM_ALL({a})", cache) == 15.0
    assert compute("AVG_ALL({a})", cache) == 5.0
    assert compute("COUNT_ALL({a})", cache) == 3.0


def test_an_empty_table_counts_zero_but_aggregates_to_blank() -> None:
    """验证空表整列计数返回零而其余聚合返回空值。"""
    cache = HistoryCache(tz=UTC, whole_stats={"a": WholeStats()})
    assert compute("COUNT_ALL({a})", cache) == 0.0
    assert compute("MIN_ALL({a})", cache) is None
    assert compute("AVG_ALL({a})", cache) is None


def test_a_column_that_was_never_fetched_counts_blank_not_zero() -> None:
    """验证未预取的整列计数返回空值而非零。"""
    assert compute("COUNT_ALL({a})", HistoryCache(tz=UTC)) is None


def test_folding_a_not_yet_persisted_value_into_the_statistics() -> None:
    """验证未落库新值并入整列统计后更新极值、总和与计数。"""
    stats = WholeStats(minimum=1.0, maximum=2.0, total=3.0, count=2)
    folded = stats.fold(9)
    assert (folded.minimum, folded.maximum, folded.total, folded.count) == (
        1.0,
        9.0,
        12.0,
        3,
    )


def test_folding_starts_the_statistics_when_there_is_nothing_yet() -> None:
    """验证空统计对象并入首个数值后初始化各项统计。"""
    folded = WholeStats().fold(4)
    assert (folded.minimum, folded.maximum, folded.total, folded.count) == (
        4.0,
        4.0,
        4.0,
        1,
    )


@pytest.mark.parametrize("value", [None, "  ", "停机"])
def test_folding_skips_what_it_cannot_read_as_a_number(value: object) -> None:
    """验证统计合并跳过无法解析为有效数值的输入。

    Args: value。
    """
    assert WholeStats(count=1).fold(value).count == 1


def test_a_cross_table_reference_reads_the_other_table_as_of_this_row() -> None:
    """验证跨表点引用读取当前时刻及之前最近的目标表值。"""
    cache = HistoryCache(
        tz=UTC,
        external_rows={
            "src": [row(48, 基准=1), row(5, 基准=2), row(-5, 基准=99)]
        },
    )
    assert compute("{src.基准} * 10", cache) == 20.0


def test_a_cross_table_reference_is_blank_before_the_other_table_starts() -> (
    None
):
    """验证当前时刻早于目标表首行时跨表引用返回空值。"""
    cache = HistoryCache(tz=UTC, external_rows={"src": [row(-5, 基准=1)]})
    assert compute("{src.基准} * 10", cache) is None


def test_a_cross_table_reference_is_blank_when_nothing_was_fetched() -> None:
    """验证未预取目标表数据时跨表引用返回空值。"""
    assert compute("{src.基准} * 10", HistoryCache(tz=UTC)) is None


def test_the_current_row_never_joins_the_other_table_s_window() -> None:
    """验证当前行不加入跨表窗口聚合。"""
    cache = HistoryCache(tz=UTC, external_rows={"src": [row(0.5, a=1)]})
    assert compute("SUM_OVER({src.a}, '1h')", cache, a=1000) == 1.0


def test_a_cross_table_whole_column_aggregate_reads_its_own_statistics() -> (
    None
):
    """验证跨表整列聚合读取目标表对应的整列统计。"""
    cache = HistoryCache(
        tz=UTC, whole_stats={"src.a": WholeStats(total=7.0, count=1)}
    )
    assert compute("SUM_ALL({src.a})", cache) == 7.0


def test_a_trial_run_reads_every_history_reference_as_unknown() -> None:
    """验证试算模式下所有历史与跨表引用均返回未知空值。"""
    parsed = parse_formula(
        "COUNT_OVER({a}, '1h') + SUM_ALL({a}) + PREV({a}) + {src.b}"
    )
    externals = build_externals(parsed.deps, empty_cache(), None)
    assert set(externals.values()) == {None}
    assert len(externals) == 4


@pytest.mark.parametrize("function", ["SUM_OVER", "AVG_OVER"])
def test_a_window_aggregate_that_overflows_is_blank(function: str) -> None:
    """验证窗口聚合发生数值溢出时返回空值。

    Args: function。
    """
    cache = window_cache(row(0.5, a=1.7e308), row(0.25, a=1.7e308))
    assert compute(f"{function}({{a}}, '1h')", cache) is None


def test_overflowing_whole_sum_is_blank_while_mean_stays_finite() -> None:
    """验证整列求和溢出时返回空值而均值保持有限。"""
    stats = WholeStats().fold(1.7e308).fold(1.7e308)
    cache = HistoryCache(tz=UTC, whole_stats={"a": stats})
    assert compute("SUM_ALL({a})", cache) is None
    assert compute("AVG_ALL({a})", cache) == 1.7e308


def test_whole_average_survives_decimal_sum_exceeding_float64() -> None:
    """验证超大总和下的整列均值计算及非有限值边界。"""
    stats = WholeStats().fold(1e308).fold(1e308)
    assert stats.average() == 1e308
    assert WholeStats(total=Decimal("1e309"), count=1).average() is None
    assert WholeStats(total=Decimal("1e1000000"), count=1).average() is None
    assert WholeStats(total=float("nan"), count=2).average() is None
    assert WholeStats(total=Decimal("Infinity"), count=2).average() is None


def test_count_all_includes_text_but_average_only_uses_finite_numbers() -> None:
    """验证整列计数包含非空文本而均值与求和仅使用有限数值。"""
    stats = WholeStats()
    for value in (True, False, "7", "停机", None, " \t", 0):
        stats = stats.fold(value)
    cache = HistoryCache(tz=UTC, whole_stats={"a": stats})
    assert compute("COUNT_ALL({a})", cache) == 5
    assert compute("AVG_ALL({a})", cache) == 2
    assert compute("SUM_ALL({a})", cache) == 8


def test_nonfinite_numeric_cells_are_blank_while_nonempty_text_is_present() -> (
    None
):
    """验证非有限数值不计入统计而非空文本视为存在。"""
    stats = WholeStats().fold(float("nan")).fold(float("inf")).fold("NaN")
    cache = HistoryCache(tz=UTC, whole_stats={"a": stats})
    assert compute("COUNT_ALL({a})", cache) == 1
    assert compute("AVG_ALL({a})", cache) is None


def test_whole_value_memoizes_per_stats_identity_and_refreshes_on_replace(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证整列聚合按统计对象复用求值结果并在替换统计后刷新。

    Args: monkeypatch。
    """
    calls = 0
    original_whole_value = (
        formula_context._whole_value  # pyright: ignore[reportPrivateUsage]
    )

    def counting_whole_value(func: str, stats: WholeStats | None) -> object:
        """记录整列求值调用次数并转发调用。Args: func, stats。"""
        nonlocal calls
        calls += 1
        return original_whole_value(func, stats)

    monkeypatch.setattr(formula_context, "_whole_value", counting_whole_value)
    first = WholeStats().fold(2).fold(4)
    cache = HistoryCache(tz=UTC, whole_stats={"a": first})
    parsed = parse_formula("AVG_ALL({a})")
    current = RowSnapshot(ts=NOW, values={})
    assert build_externals(parsed.deps, cache, current) == {
        ("all", "AVG_ALL", "a"): 3.0
    }
    assert build_externals(parsed.deps, cache, current) == {
        ("all", "AVG_ALL", "a"): 3.0
    }
    assert calls == 1

    cache.whole_stats = {"a": first.fold(6)}
    assert build_externals(parsed.deps, cache, current) == {
        ("all", "AVG_ALL", "a"): 4.0
    }
    assert calls == 2

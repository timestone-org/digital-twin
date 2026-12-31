"""验证窗口聚合在逐行重算时的读写次数、结果一致性与缓存隔离契约。"""

from datetime import UTC, datetime, timedelta

import pytest

from platform_server.apps.dataset.formula import (
    HistoryCache,
    RowSnapshot,
    build_externals,
    parse_formula,
)

START = datetime(2026, 11, 9, 0, 0, tzinfo=UTC)  # 测试基准起始时刻
ROWS = 400  # 测试样本行数
FUNCS = (  # 待验证的窗口聚合函数列表
    "SUM_OVER",
    "AVG_OVER",
    "MIN_OVER",
    "MAX_OVER",
    "COUNT_OVER",
    "FIRST_OVER",
    "LAST_OVER",
    "ALL_ZERO_OVER",
)
CELLS: tuple[object, ...] = (  # 覆盖空值、异常串与各类数值的样本值
    None,
    "坏值",
    "1.5",
    0,
    0.0,
    -2,
    3.25,
    7,
    "",
    1e300,
)


def minutes(count: int) -> datetime:
    """计算基准起始时刻之后指定分钟数对应的时刻。Args: count。"""
    return START + timedelta(minutes=count)


def window_values(
    source: str, rows: list[RowSnapshot], *, shared: HistoryCache | None
) -> list[object]:
    """逐行计算窗口引用结果并依次并入历史行。

    Args: source, rows, shared。
    """
    parsed = parse_formula(source)
    (window,) = parsed.deps.window
    key = ("win", window.func, window.key, window.spec.literal)
    series: list[RowSnapshot] = []
    results: list[object] = []
    for current in rows:
        cache = shared or HistoryCache(tz=UTC)
        cache.window_rows = {window.spec.literal: series}
        results.append(build_externals(parsed.deps, cache, current)[key])
        series.append(current)
    return results


def test_a_shared_cache_reads_each_cell_once_not_once_per_row(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证复用历史缓存时单元格读取次数维持在线性范围。Args: monkeypatch。"""
    rows = [
        RowSnapshot(ts=minutes(i), values={"a": float(i)}) for i in range(ROWS)
    ]
    reads = 0
    original = RowSnapshot.get

    def counted(self: RowSnapshot, key: str) -> object:
        """累计单元格读取次数并转发取值。Args: key。"""
        nonlocal reads
        reads += 1
        return original(self, key)

    monkeypatch.setattr(RowSnapshot, "get", counted)

    window_values("SUM_OVER({a}, 'today')", rows, shared=HistoryCache(tz=UTC))

    assert reads <= 4 * ROWS


@pytest.mark.parametrize("func", FUNCS)
def test_the_shared_index_agrees_with_one_built_from_scratch(func: str) -> None:
    """验证复用历史缓存与逐行重建所得窗口聚合结果一致。Args: func。"""
    offset = FUNCS.index(func)
    rows = [
        RowSnapshot(
            ts=minutes((i * 37 + offset) % 1500),
            values={"a": CELLS[(i * 7 + offset) % len(CELLS)]},
        )
        for i in range(ROWS)
    ]
    rows.sort(key=lambda row: row.ts)
    source = f"{func}({{a}}, 'today')"

    shared = window_values(source, rows, shared=HistoryCache(tz=UTC))
    fresh = window_values(source, rows, shared=None)

    assert shared == fresh


def test_a_reused_cache_rebuilds_when_handed_a_different_series() -> None:
    """验证更换历史行序列后复用缓存不会混入旧序列结果。"""
    cache = HistoryCache(tz=UTC)
    parsed = parse_formula("SUM_OVER({a}, 'today')")
    key = ("win", "SUM_OVER", "a", "today")
    current = RowSnapshot(ts=minutes(10), values={})

    cache.window_rows = {"today": [RowSnapshot(ts=minutes(1), values={"a": 1})]}
    first = build_externals(parsed.deps, cache, current)[key]
    cache.window_rows = {"today": [RowSnapshot(ts=minutes(1), values={"a": 5})]}
    second = build_externals(parsed.deps, cache, current)[key]

    assert (first, second) == (1.0, 5.0)

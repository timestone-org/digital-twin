"""验证特征筛选与主成分分析算子的行为、目标列保护及拟合参数回灌。"""

from typing import Any

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.fitting import (
    PLAN_METHOD,
    PLAN_RANDOM_STATE,
    PLAN_TARGET,
    PLAN_TEST_RATIO,
)

STRONG = "有用的列"  # 与目标列强相关的测试列名。
WIDE = "量纲大的列"  # 量纲较大但与目标无关的测试列名。
TARGET = "能耗"  # 测试目标列名。
ROWS = 20  # 测试数据帧行数。

PLAN = {  # 默认训练切分方案。
    PLAN_TARGET: TARGET,
    PLAN_METHOD: "time_order",
    PLAN_TEST_RATIO: 0.2,
    PLAN_RANDOM_STATE: 0,
}


def _frame() -> Frame:
    """构造包含强相关列、大量纲列和目标列的测试数据帧。"""
    rows = tuple(
        (
            float(index),
            float((index % 3) * 1000),
            float(index) * 2.0 + 1.0,
        )
        for index in range(ROWS)
    )
    return Frame(
        columns=(
            FrameColumn(key=STRONG, name=STRONG, dtype="number"),
            FrameColumn(key=WIDE, name=WIDE, dtype="number"),
            FrameColumn(key=TARGET, name=TARGET, dtype="number"),
        ),
        rows=rows,
    )


def _built(code: str, **config: Any) -> Any:
    """构建并绑定默认运行环境的指定算子实例。

    Args: code, config。
    """
    operator, _ = registry.build(code, config)
    operator.bind_runtime(tz_offset_minutes=0, split_plan=PLAN)
    return operator


def _ran(code: str, frame: Frame, **config: Any) -> Frame:
    """构建并执行指定算子后返回输出数据帧。

    Args: code, frame, config。
    """
    produced = _built(code, **config).run({"frame": frame})["frame"]
    assert isinstance(produced, Frame)
    return produced


def test_selecting_by_correlation_keeps_the_column_that_matters() -> None:
    """验证按相关性筛选时保留与目标相关的特征列。"""
    got = _ran("select_feature", _frame(), method="correlation", top_k=1)
    assert STRONG in got.keys
    assert WIDE not in got.keys


def test_correlation_with_an_unlabeled_split_explains_the_missing_target() -> (
    None
):
    """验证无目标列切分下按相关性筛选会返回明确错误说明。"""
    operator, _ = registry.build("select_feature", {"method": "correlation"})
    split = registry.get("split_samples").CONFIG_MODEL()
    operator.bind_runtime(
        tz_offset_minutes=0,
        split_plan=split.model_dump(),
    )
    with pytest.raises(OperatorError, match=r"目标列.*方差"):
        operator.run({"frame": _frame()})


def test_selecting_by_variance_falls_for_the_unit() -> None:
    """验证按方差筛选时会优先保留量纲更大的特征列。"""
    got = _ran("select_feature", _frame(), method="variance", top_k=1)
    assert WIDE in got.keys


def test_the_target_column_is_never_selected_away() -> None:
    """验证特征筛选不会移除目标列。"""
    got = _ran("select_feature", _frame(), method="variance", top_k=1)
    assert TARGET in got.keys


def test_the_ranking_round_trips() -> None:
    """验证特征筛选结果可通过拟合参数回灌复现。"""
    trained = _built("select_feature", method="correlation", top_k=1)
    trained.run({"frame": _frame()})
    served = _built("select_feature", method="correlation", top_k=1)
    served.load_fitted(trained.dump_fitted() or {})
    got = served.run({"frame": _frame()})["frame"]
    assert STRONG in got.keys
    assert WIDE not in got.keys


def test_a_ranking_with_duplicates_is_refused() -> None:
    """验证含重复列名的筛选拟合参数会被拒绝加载。"""
    with pytest.raises(OperatorError, match="重复"):
        _built("select_feature").load_fitted({"kept": [STRONG, STRONG]})


def test_pca_replaces_the_columns_with_components() -> None:
    """验证主成分分析将特征列替换为成分列并保留目标列。"""
    got = _ran("pca", _frame(), n_components=1)
    assert got.keys == (TARGET, "pc1")


def test_the_axes_round_trip_and_project_the_same() -> None:
    """验证主成分投影轴回灌后得到一致的投影结果。"""
    trained = _built("pca", n_components=1)
    first = trained.run({"frame": _frame()})["frame"]
    served = _built("pca", n_components=1)
    served.load_fitted(trained.dump_fitted() or {})
    second = served.run({"frame": _frame()})["frame"]
    assert first.values_of("pc1") == pytest.approx(second.values_of("pc1"))


def test_axes_that_do_not_match_the_columns_are_refused() -> None:
    """验证投影轴维度与列名不匹配时拒绝加载。"""
    with pytest.raises(OperatorError, match="对不上"):
        _built("pca").load_fitted(
            {
                "columns": [STRONG, WIDE],
                "mean": [0.0, 0.0],
                "components": [[1.0]],
            }
        )


def test_asking_for_more_components_than_possible_is_refused() -> None:
    """验证请求主成分数量超过上限时返回明确错误说明。"""
    with pytest.raises(OperatorError, match="最多给得出"):
        _ran("pca", _frame(), n_components=5)


def test_both_declare_their_columns_as_unknowable() -> None:
    """验证特征筛选与主成分分析算子均声明输出列动态不可预知。"""
    for code in ("select_feature", "pca"):
        operator = registry.get(code)
        declared = operator.describe_columns(
            operator.CONFIG_MODEL(), {"frame": (STRONG, WIDE)}
        )
        assert declared["frame"] is None, code

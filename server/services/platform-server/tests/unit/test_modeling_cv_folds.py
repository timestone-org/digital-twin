"""验证交叉验证折切分的下标集合、顺序及大样本下的耗时预算。"""

import time

from platform_server.apps.modeling.operators.diagnostics import _folds

_BUDGET_S = 2.0  # 大帧切折耗时上限（秒）


def test_kfold_holds_out_each_block_once() -> None:
    """验证 K 折切分使每个数据块恰好作为验证集出现一次。"""
    assert _folds(10, 3, "kfold") == [
        ([3, 4, 5, 6, 7, 8, 9], [0, 1, 2]),
        ([0, 1, 2, 6, 7, 8, 9], [3, 4, 5]),
        ([0, 1, 2, 3, 4, 5], [6, 7, 8, 9]),
    ]


def test_forward_chain_only_trains_on_earlier_rows() -> None:
    """验证前向链切分仅使用当前验证折之前的历史行作为训练集。"""
    assert _folds(6, 3, "forward_chain") == [
        ([0, 1], [2, 3]),
        ([0, 1, 2, 3], [4, 5]),
    ]


def test_kfold_on_a_wide_frame_is_linear() -> None:
    """验证大规模样本执行 K 折切分时满足线性耗时预算与总行数约束。"""
    started = time.perf_counter()
    made = _folds(60_000, 5, "kfold")
    assert time.perf_counter() - started < _BUDGET_S
    assert sum(len(train) for train, _test in made) == 4 * 60_000

"""按样本时间顺序划分连续验证折。"""

_MIN_FOLDS = 2  # 最小折数
_MIN_SAMPLES = 2  # 切折所需最小样本数


def time_fold_ids(count: int, folds: int) -> list[int]:
    """按时间顺序将样本划分为连续折并返回每条样本的折号。

    Args: count, folds。
    """
    if folds < _MIN_FOLDS:
        raise ValueError("折数至少是 2")
    if count < _MIN_SAMPLES:
        raise ValueError("样本至少要 2 条才能切折")
    actual = min(folds, count)
    base, extra = divmod(count, actual)
    ids: list[int] = []
    for fold in range(actual):
        length = base + (1 if fold < extra else 0)
        ids.extend([fold] * length)
    return ids

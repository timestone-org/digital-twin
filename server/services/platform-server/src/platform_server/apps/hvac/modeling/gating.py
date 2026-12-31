"""按预测区间宽度划分预测可靠性档位。

口径见 AC_STARTUP_DESIGN §6.5。
"""

WIDTH_RELIABLE_MINUTES = 30.0  # 可靠档区间宽度上限（分钟）
WIDTH_INDICATIVE_MINUTES = 60.0  # 参考档区间宽度上限（分钟）

RELIABILITY_RELIABLE = "reliable"  # 可靠档标识
RELIABILITY_INDICATIVE = "indicative"  # 参考档标识
RELIABILITY_WEAK = "weak"  # 较弱档标识

RELIABILITIES: frozenset[str] = frozenset(  # 全部可靠性档位集合
    {RELIABILITY_RELIABLE, RELIABILITY_INDICATIVE, RELIABILITY_WEAK}
)


def reliability(interval_width_minutes: float) -> str:
    """根据预测区间宽度判定可靠性档位。

    Args: interval_width_minutes。
    """
    if interval_width_minutes <= WIDTH_RELIABLE_MINUTES:
        return RELIABILITY_RELIABLE
    if interval_width_minutes <= WIDTH_INDICATIVE_MINUTES:
        return RELIABILITY_INDICATIVE
    return RELIABILITY_WEAK

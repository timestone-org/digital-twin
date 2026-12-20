"""提供基于样本时间新旧的衰减权重计算能力。

口径见 AC_STARTUP_DESIGN §6.4。
"""

from collections.abc import Sequence
from datetime import datetime

_SECONDS_PER_DAY = 86400.0  # 每日秒数


def decay_weights(
    started_ats: Sequence[datetime], *, half_life_days: float
) -> list[float]:
    """按指定半衰期计算各样本的时间衰减权重。

    Args: started_ats, half_life_days。
    """
    if half_life_days <= 0:
        raise ValueError("半衰期必须是正数")
    if not started_ats:
        return []
    newest = max(started_ats)
    return [
        0.5
        ** (
            (newest - moment).total_seconds()
            / _SECONDS_PER_DAY
            / half_life_days
        )
        for moment in started_ats
    ]

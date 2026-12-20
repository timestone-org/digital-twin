"""训练前正常工况时长筛选与达标标签一致性校验。"""

from collections.abc import Sequence
from dataclasses import dataclass

from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    instant_compliance,
)
from platform_server.apps.hvac.rooms import RoomUnit

MAX_NORMAL_DURATION_MINUTES = 60  # 正常工况时长上限（分钟）


@dataclass(frozen=True)
class Curated:
    """筛选后的保留样本及各类异常样本计数。"""

    kept: tuple[EpisodeSample, ...]
    contradictory_count: int
    unexplained_zero_count: int
    overlong_episode_count: int


def is_instantly_compliant(
    sample: EpisodeSample,
    units: Sequence[RoomUnit],
    *,
    timezone: str,
) -> bool:
    """判定开机起始时刻房间是否已达标。

    Args: sample, units, timezone。
    """
    found = instant_compliance(
        sample.conditions, units=units, timezone=timezone
    )
    return found == 1.0


def curate(
    samples: Sequence[EpisodeSample],
    *,
    units: Sequence[RoomUnit],
    timezone: str,
) -> Curated:
    """按正常工况时长上限筛选样本并统计达标标签不一致情况。

    Args: samples, units, timezone。
    """
    kept: list[EpisodeSample] = []
    contradictory = 0
    unexplained = 0
    overlong_episode_count = 0
    for sample in samples:
        if sample.duration_minutes > MAX_NORMAL_DURATION_MINUTES:
            overlong_episode_count += 1
            continue
        is_compliant = is_instantly_compliant(sample, units, timezone=timezone)
        if is_compliant and sample.duration_minutes != 0:
            contradictory += 1
            continue
        if not is_compliant and sample.duration_minutes == 0:
            unexplained += 1
        kept.append(sample)
    return Curated(
        kept=tuple(kept),
        contradictory_count=contradictory,
        unexplained_zero_count=unexplained,
        overlong_episode_count=overlong_episode_count,
    )

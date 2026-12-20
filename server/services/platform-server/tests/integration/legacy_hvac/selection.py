"""提供按历史同工况误差选择单机预测模型的判定工具。"""

import uuid
from dataclasses import dataclass
from datetime import datetime

from platform_server.apps.hvac.crud import ac_selection
from platform_server.apps.hvac.models import AcSelectionPolicy
from platform_server.apps.hvac.schemas.ac_model import PredictReadingsIn
from platform_server.apps.hvac.services.sessions import Sessions

_MIN_PAIRS = 12  # 最少配对样本数


@dataclass(frozen=True)
class Selection:
    """封装单次预测的模型选择策略与判定结果。"""

    policy: AcSelectionPolicy
    is_acute: bool
    should_use_recent: bool
    count: int

    @property
    def model_id(self) -> uuid.UUID:
        """返回本次判定选中的模型标识。"""
        return (
            self.policy.recent_id
            if self.should_use_recent
            else self.policy.balanced_id
        )


def prefer_recent(pairs: list[ac_selection.Comparison]) -> bool:
    """依据配对误差判断是否优先采用近期模型。

    Args: pairs。
    """
    if len(pairs) < _MIN_PAIRS:
        return False
    ae = sum(
        abs(recent - y) - abs(balanced - y) for y, balanced, recent in pairs
    )
    se = sum(
        (recent - y) ** 2 - (balanced - y) ** 2 for y, balanced, recent in pairs
    )
    return ae < 0 and se <= 0


async def decide(
    sessions: Sessions,
    model_id: uuid.UUID,
    at: datetime,
    readings: dict[str, PredictReadingsIn],
) -> Selection | None:
    """针对给定时刻与读数决定采用的预测模型。

    Args: sessions, model_id, at, readings。
    """
    async with sessions.session() as session:
        policy = await ac_selection.policy_for(session, model_id)
        if policy is None or not await ac_selection.candidates_match(
            session, policy
        ):
            return None
        unit = readings.get(policy.serial)
        is_acute = unit is not None and ac_selection.qualifies(
            policy, unit.workshop_temp_avg, unit.workshop_humidity_avg
        )
        pairs = (
            await ac_selection.completed_pairs(session, policy, at)
            if is_acute
            else []
        )
        return Selection(policy, is_acute, prefer_recent(pairs), len(pairs))

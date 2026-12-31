"""提供开机预测留存、房间生效模型时间线与历史预测补全任务的数据访问能力。"""

from platform_server.apps.hvac.crud._prediction_base import (
    EpisodePredictionCrudBase,
    PredictionBackfillCrudBase,
    PredictionKey,
    RoomModelHistoryCrudBase,
)
from platform_server.apps.hvac.models import (
    AcStartupEpisode,
    AcStartupPrediction,
    AcStartupPredictionBackfill,
    RoomStartupModelHistory,
)

_STARTUP_PREDICTION_COLUMN = "predicted_duration_minutes"  # 开机预测时长列名
_STARTUP_LOCK_PREFIX = "hvac:startup_pred"  # MySQL 房间开机预测锁前缀


class AcStartupPredictionCrud(EpisodePredictionCrudBase[AcStartupPrediction]):
    """提供开机预测留存记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化开机预测留存数据访问对象。"""
        super().__init__(
            AcStartupPrediction,
            predicted_column_name=_STARTUP_PREDICTION_COLUMN,
            predicted_column=AcStartupPrediction.predicted_duration_minutes,
            lock_key_prefix=_STARTUP_LOCK_PREFIX,
        )

    def _predicted_minutes(self, prediction: AcStartupPrediction) -> float:
        """读取开机预测记录的预测达标分钟数。

        Args: prediction。
        """
        return prediction.predicted_duration_minutes


class RoomStartupModelHistoryCrud(
    RoomModelHistoryCrudBase[RoomStartupModelHistory]
):
    """提供房间开机生效模型时间线记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化房间开机生效模型时间线数据访问对象。"""
        super().__init__(RoomStartupModelHistory)


class AcStartupPredictionBackfillCrud(
    PredictionBackfillCrudBase[
        AcStartupPredictionBackfill, AcStartupEpisode, AcStartupPrediction
    ]
):
    """提供开机历史预测补全任务的数据访问能力。"""

    def __init__(self) -> None:
        """初始化开机历史预测补全任务数据访问对象。"""
        super().__init__(
            AcStartupPredictionBackfill,
            episode_model=AcStartupEpisode,
            predicted_column_name=_STARTUP_PREDICTION_COLUMN,
        )

    def _predicted_minutes(self, prediction: AcStartupPrediction) -> float:
        """读取开机预测记录的预测达标分钟数。

        Args: prediction。
        """
        return prediction.predicted_duration_minutes


ac_startup_prediction_crud = AcStartupPredictionCrud()
room_model_history_crud = RoomStartupModelHistoryCrud()
ac_startup_backfill_crud = AcStartupPredictionBackfillCrud()

__all__ = [
    "AcStartupPredictionBackfillCrud",
    "AcStartupPredictionCrud",
    "PredictionKey",
    "RoomStartupModelHistoryCrud",
    "ac_startup_backfill_crud",
    "ac_startup_prediction_crud",
    "room_model_history_crud",
]

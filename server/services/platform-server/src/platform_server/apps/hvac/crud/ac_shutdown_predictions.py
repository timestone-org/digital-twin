"""提供关机预测留存、房间生效关机模型时间线与历史补全任务的数据访问能力。"""

from platform_server.apps.hvac.crud._prediction_base import (
    EpisodePredictionCrudBase,
    PredictionBackfillCrudBase,
    RoomModelHistoryCrudBase,
)
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    RoomShutdownModelHistory,
)

_SHUTDOWN_PREDICTION_COLUMN = "predicted_loss_minutes"  # 关机失标预测时长列名
_SHUTDOWN_LOCK_PREFIX = "hvac:shutdown_pred"  # MySQL 房间关机预测锁前缀


class AcShutdownPredictionCrud(EpisodePredictionCrudBase[AcShutdownPrediction]):
    """提供关机预测留存记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化关机预测留存数据访问对象。"""
        super().__init__(
            AcShutdownPrediction,
            predicted_column_name=_SHUTDOWN_PREDICTION_COLUMN,
            predicted_column=AcShutdownPrediction.predicted_loss_minutes,
            lock_key_prefix=_SHUTDOWN_LOCK_PREFIX,
        )

    def _predicted_minutes(self, prediction: AcShutdownPrediction) -> float:
        """读取关机预测记录的预测失标分钟数。

        Args: prediction。
        """
        return prediction.predicted_loss_minutes


class RoomShutdownModelHistoryCrud(
    RoomModelHistoryCrudBase[RoomShutdownModelHistory]
):
    """提供房间关机生效模型时间线记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化房间关机生效模型时间线数据访问对象。"""
        super().__init__(RoomShutdownModelHistory)


class AcShutdownPredictionBackfillCrud(
    PredictionBackfillCrudBase[
        AcShutdownPredictionBackfill, AcShutdownEpisode, AcShutdownPrediction
    ]
):
    """提供关机历史预测补全任务的数据访问能力。"""

    def __init__(self) -> None:
        """初始化关机历史预测补全任务数据访问对象。"""
        super().__init__(
            AcShutdownPredictionBackfill,
            episode_model=AcShutdownEpisode,
            predicted_column_name=_SHUTDOWN_PREDICTION_COLUMN,
        )

    def _predicted_minutes(self, prediction: AcShutdownPrediction) -> float:
        """读取关机预测记录的预测失标分钟数。

        Args: prediction。
        """
        return prediction.predicted_loss_minutes


ac_shutdown_prediction_crud = AcShutdownPredictionCrud()
room_shutdown_model_history_crud = RoomShutdownModelHistoryCrud()
ac_shutdown_backfill_crud = AcShutdownPredictionBackfillCrud()

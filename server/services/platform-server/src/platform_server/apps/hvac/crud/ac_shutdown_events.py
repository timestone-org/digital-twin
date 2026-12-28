"""提供关机事件与人工排除记录的数据访问能力。"""

from lib.utils.ids import uuid7
from platform_server.apps.hvac.crud._episode_base import (
    EpisodeCrudBase,
    EpisodeExclusionCrudBase,
)
from platform_server.apps.hvac.models import (
    AcShutdownEpisode,
    AcShutdownExclusion,
)
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE

_SHUTDOWN_UPSERT_COLUMNS = (  # 关机事件冲突更新字段序列
    "room_id",
    "running_set",
    "lost_at",
    "loss_minutes",
    "hold_minutes",
    "outcome",
    "readings",
    "temp_slope_5m",
    "humidity_slope_5m",
    "predicted_loss_minutes",
    "predicted_model_id",
    "predicted_model_version_id",
    "prediction_source",
)


class AcShutdownEpisodeCrud(
    EpisodeCrudBase[AcShutdownEpisode, AcShutdownExclusion]
):
    """提供关机事件记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化关机事件数据访问对象。"""
        super().__init__(
            AcShutdownEpisode,
            exclusion_model=AcShutdownExclusion,
            predicted_column=AcShutdownEpisode.predicted_loss_minutes,
            usable_outcome=SHUTDOWN_OUTCOME_USABLE,
            upsert_update_columns=_SHUTDOWN_UPSERT_COLUMNS,
        )

    def _episode_values(self, episode: AcShutdownEpisode) -> dict[str, object]:
        """将关机事件实体转换为批量写入所需的字段映射。

        Args: episode。
        """
        return {
            "id": uuid7(),
            "batch_id": episode.batch_id,
            "room_id": episode.room_id,
            "started_at": episode.started_at,
            "running_set": list(episode.running_set),
            "lost_at": episode.lost_at,
            "loss_minutes": episode.loss_minutes,
            "hold_minutes": episode.hold_minutes,
            "outcome": episode.outcome,
            "readings": dict(episode.readings),
            "temp_slope_5m": episode.temp_slope_5m,
            "humidity_slope_5m": episode.humidity_slope_5m,
            "predicted_loss_minutes": episode.predicted_loss_minutes,
            "predicted_model_id": episode.predicted_model_id,
            "predicted_model_version_id": episode.predicted_model_version_id,
            "prediction_source": episode.prediction_source,
        }


class AcShutdownExclusionCrud(
    EpisodeExclusionCrudBase[AcShutdownExclusion, AcShutdownEpisode]
):
    """提供关机事件人工排除记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化关机事件人工排除数据访问对象。"""
        super().__init__(AcShutdownExclusion, episode_model=AcShutdownEpisode)


ac_shutdown_episode_crud = AcShutdownEpisodeCrud()
ac_shutdown_exclusion_crud = AcShutdownExclusionCrud()

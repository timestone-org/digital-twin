"""汇聚 platform schema 的全部 HVAC ORM 模型并对外导出。"""

from platform_server.apps.hvac.models.ac_data_binding import AcDataBinding
from platform_server.apps.hvac.models.ac_dispatch import AcDispatch
from platform_server.apps.hvac.models.ac_metric_limit import AcMetricLimit
from platform_server.apps.hvac.models.ac_model import AcModel
from platform_server.apps.hvac.models.ac_model_artifact import AcModelArtifact
from platform_server.apps.hvac.models.ac_model_prediction import (
    AcModelPrediction,
)
from platform_server.apps.hvac.models.ac_model_publication import (
    AcModelPublication,
)
from platform_server.apps.hvac.models.ac_model_set_binding import (
    AcModelSetBinding,
)
from platform_server.apps.hvac.models.ac_selection import (
    AcSelectionForecast,
    AcSelectionPolicy,
)
from platform_server.apps.hvac.models.ac_shutdown_batch import (
    AcShutdownBatch,
)
from platform_server.apps.hvac.models.ac_shutdown_episode import (
    AcShutdownEpisode,
)
from platform_server.apps.hvac.models.ac_shutdown_exclusion import (
    AcShutdownExclusion,
)
from platform_server.apps.hvac.models.ac_shutdown_prediction import (
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    RoomShutdownModelHistory,
)
from platform_server.apps.hvac.models.ac_shutdown_shard import (
    AcShutdownShard,
)
from platform_server.apps.hvac.models.ac_startup_batch import AcStartupBatch
from platform_server.apps.hvac.models.ac_startup_episode import (
    AcStartupEpisode,
)
from platform_server.apps.hvac.models.ac_startup_exclusion import (
    AcStartupExclusion,
)
from platform_server.apps.hvac.models.ac_startup_prediction import (
    AcStartupPrediction,
    AcStartupPredictionBackfill,
    RoomStartupModelHistory,
)
from platform_server.apps.hvac.models.ac_startup_shard import AcStartupShard
from platform_server.apps.hvac.models.ac_training_schedule import (
    AcTrainingSchedule,
)
from platform_server.apps.hvac.models.ac_unit import AcUnit
from platform_server.apps.hvac.models.base import Base
from platform_server.apps.hvac.models.room import Room
from platform_server.apps.hvac.models.workflow_binding import (
    AcWorkflowBinding,
    AcWorkflowCombinationBinding,
)
from platform_server.apps.hvac.models.workshop import Workshop

__all__ = [
    "AcDataBinding",
    "AcDispatch",
    "AcMetricLimit",
    "AcModel",
    "AcModelArtifact",
    "AcModelPrediction",
    "AcModelPublication",
    "AcModelSetBinding",
    "AcSelectionForecast",
    "AcSelectionPolicy",
    "AcShutdownBatch",
    "AcShutdownEpisode",
    "AcShutdownExclusion",
    "AcShutdownPrediction",
    "AcShutdownPredictionBackfill",
    "AcShutdownShard",
    "AcStartupBatch",
    "AcStartupEpisode",
    "AcStartupExclusion",
    "AcStartupPrediction",
    "AcStartupPredictionBackfill",
    "AcStartupShard",
    "AcTrainingSchedule",
    "AcUnit",
    "AcWorkflowBinding",
    "AcWorkflowCombinationBinding",
    "Base",
    "Room",
    "RoomShutdownModelHistory",
    "RoomStartupModelHistory",
    "Workshop",
]

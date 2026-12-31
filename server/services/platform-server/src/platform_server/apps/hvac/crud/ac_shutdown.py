"""提供关机事件抽取批次与分片的数据访问能力。"""

from platform_server.apps.hvac.crud._episode_base import (
    EpisodeBatchCrudBase,
    EpisodeShardCrudBase,
)
from platform_server.apps.hvac.models import AcShutdownBatch, AcShutdownShard


class AcShutdownBatchCrud(EpisodeBatchCrudBase[AcShutdownBatch]):
    """提供关机事件抽取批次记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化关机事件抽取批次数据访问对象。"""
        super().__init__(AcShutdownBatch)


class AcShutdownShardCrud(EpisodeShardCrudBase[AcShutdownShard]):
    """提供关机事件抽取分片记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化关机事件抽取分片数据访问对象。"""
        super().__init__(AcShutdownShard)


ac_shutdown_batch_crud = AcShutdownBatchCrud()
ac_shutdown_shard_crud = AcShutdownShardCrud()

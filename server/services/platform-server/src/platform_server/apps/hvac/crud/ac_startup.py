"""提供开机事件抽取批次与分片的数据访问能力。"""

from platform_server.apps.hvac.crud._episode_base import (
    EpisodeBatchCrudBase,
    EpisodeShardCrudBase,
)
from platform_server.apps.hvac.models import AcStartupBatch, AcStartupShard


class AcStartupBatchCrud(EpisodeBatchCrudBase[AcStartupBatch]):
    """提供开机事件抽取批次记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化开机事件抽取批次数据访问对象。"""
        super().__init__(AcStartupBatch)


class AcStartupShardCrud(EpisodeShardCrudBase[AcStartupShard]):
    """提供开机事件抽取分片记录的数据访问能力。"""

    def __init__(self) -> None:
        """初始化开机事件抽取分片数据访问对象。"""
        super().__init__(AcStartupShard)


ac_startup_batch_crud = AcStartupBatchCrud()
ac_startup_shard_crud = AcStartupShardCrud()

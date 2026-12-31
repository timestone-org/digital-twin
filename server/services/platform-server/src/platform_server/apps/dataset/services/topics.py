"""定义数据台账实时变更主题的命名、权限码与登记解析能力。"""

import uuid

from platform_server.apps.dataset.catalog import DATASET_VIEW
from platform_server.realtime import TopicRegistrar

TOPIC_PREFIX = "dataset"  # 台账主题前缀
TOPIC_SEPARATOR = ":"  # 主题分隔符
TOPIC_REQUIRED_CODE = DATASET_VIEW  # 订阅台账主题所需权限码
PUBLISHER_NAME = "platform-dataset"  # 台账主题推送方标识


def topic_of(table_id: uuid.UUID) -> str:
    """生成指定台账对应的实时变更主题名。Args: table_id。"""
    return f"{TOPIC_PREFIX}{TOPIC_SEPARATOR}{table_id}"


async def declare_table(realtime: TopicRegistrar, table_id: uuid.UUID) -> bool:
    """向实时通道登记指定台账的变更主题。Args: realtime, table_id。"""
    return await realtime.declare(
        topic=topic_of(table_id),
        required_code=TOPIC_REQUIRED_CODE,
        publisher=PUBLISHER_NAME,
    )


def table_id_of(topic: str) -> uuid.UUID | None:
    """将台账主题名解析为台账标识。Args: topic。"""
    prefix, separator, identifier = topic.partition(TOPIC_SEPARATOR)
    if not separator or prefix != TOPIC_PREFIX:
        return None
    try:
        return uuid.UUID(identifier)
    except ValueError:
        return None

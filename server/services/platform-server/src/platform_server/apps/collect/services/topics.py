"""定义采集数据源实时主题的命名、权限码及登记解析能力（ADR-0007）。"""

import uuid

from platform_server.apps.collect.catalog import COLLECT_VIEW
from platform_server.realtime import TopicRegistrar

TOPIC_PREFIX = "collect"  # 采集主题前缀
TOPIC_SEPARATOR = ":"  # 主题分隔符
TOPIC_REQUIRED_CODE = COLLECT_VIEW  # 订阅采集主题所需权限码
PUBLISHER_NAME = "platform-collect"  # 采集主题推送方标识


def topic_of(source_id: uuid.UUID) -> str:
    """生成指定数据源对应的实时主题名。Args: source_id。"""
    return f"{TOPIC_PREFIX}{TOPIC_SEPARATOR}{source_id}"


async def declare_source(
    realtime: TopicRegistrar, source_id: uuid.UUID
) -> bool:
    """向实时通道登记指定数据源的主题。Args: realtime, source_id。"""
    return await realtime.declare(
        topic=topic_of(source_id),
        required_code=TOPIC_REQUIRED_CODE,
        publisher=PUBLISHER_NAME,
    )


def source_id_of(topic: str) -> uuid.UUID | None:
    """将采集主题名解析为数据源标识。Args: topic。"""
    prefix, separator, identifier = topic.partition(TOPIC_SEPARATOR)
    if not separator or prefix != TOPIC_PREFIX:
        return None
    try:
        return uuid.UUID(identifier)
    except ValueError:
        return None

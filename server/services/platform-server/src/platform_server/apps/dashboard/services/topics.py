"""提供大屏实时主题命名与所需权限定义。"""

import uuid

from platform_server.apps.dashboard.catalog import DASHBOARD_VIEW

TOPIC_PREFIX = "dashboard"  # 大屏主题前缀
TOPIC_SEPARATOR = ":"  # 主题前缀与标识分隔符
TOPIC_REQUIRED_CODE = DASHBOARD_VIEW  # 订阅大屏主题所需的权限码
PUBLISHER_NAME = "platform-publisher"  # 主题推送方名称


def topic_of(dashboard_id: uuid.UUID) -> str:
    """生成指定大屏对应的实时主题名。

    Args: dashboard_id。
    """
    return f"{TOPIC_PREFIX}{TOPIC_SEPARATOR}{dashboard_id}"


def dashboard_id_of(topic: str) -> uuid.UUID | None:
    """将实时主题名解析为大屏标识，不合法时返回空值。

    Args: topic。
    """
    prefix, separator, identifier = topic.partition(TOPIC_SEPARATOR)
    if not separator or prefix != TOPIC_PREFIX:
        return None
    try:
        return uuid.UUID(identifier)
    except ValueError:
        return None

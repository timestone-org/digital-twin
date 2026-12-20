"""匿名授权内部接口的请求与响应模型。"""

from pydantic import Field

from realtime_hub.apps.channel.schemas.topic import (
    PUBLISHER_MAX_LENGTH,
    TOPIC_MAX_LENGTH,
    InputModel,
    OutputModel,
)

TICKET_HASH_LENGTH = 64  # 票据指纹固定长度
TICKET_HASH_PATTERN = r"^[0-9a-f]{64}$"  # 票据指纹格式正则


class PublicGrantDeclareIn(InputModel):
    """登记一枚票据对某个主题的匿名订阅授权。"""

    ticket_hash: str = Field(
        min_length=TICKET_HASH_LENGTH,
        max_length=TICKET_HASH_LENGTH,
        pattern=TICKET_HASH_PATTERN,
    )
    topic: str = Field(min_length=1, max_length=TOPIC_MAX_LENGTH)
    publisher: str = Field(min_length=1, max_length=PUBLISHER_MAX_LENGTH)


class PublicGrantListOut(OutputModel):
    """表示指定推送方名下的全部匿名授权指纹列表。"""

    publisher: str
    ticket_hashes: list[str]


class PublicGrantRevokeOut(OutputModel):
    """表示匿名授权注销结果。"""

    ticket_hash: str
    is_removed: bool

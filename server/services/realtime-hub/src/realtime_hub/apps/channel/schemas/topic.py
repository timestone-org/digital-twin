"""主题与推送内部接口的请求与响应模型。"""

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

TOPIC_MAX_LENGTH = 200  # 主题名称最大长度
CODE_MAX_LENGTH = 64  # 权限码最大长度
PUBLISHER_MAX_LENGTH = 64  # 推送方名称最大长度


class InputModel(BaseModel):
    """拒绝未定义字段的入参基类。"""

    model_config = ConfigDict(extra="forbid")


class OutputModel(BaseModel):
    """支持从属性构造的出参基类。"""

    model_config = ConfigDict(from_attributes=True)


class TopicDeclareIn(InputModel):
    """登记主题请求体。"""

    topic: str = Field(min_length=1, max_length=TOPIC_MAX_LENGTH)
    required_code: str = Field(min_length=1, max_length=CODE_MAX_LENGTH)
    publisher: str = Field(min_length=1, max_length=PUBLISHER_MAX_LENGTH)


class TopicRevokeOut(OutputModel):
    """主题注销响应体。"""

    topic: str
    is_removed: bool


class PublishIn(InputModel):
    """消息推送请求体。"""

    topic: str = Field(min_length=1, max_length=TOPIC_MAX_LENGTH)
    items: list[dict[str, Any]]


class PublishOut(OutputModel):
    """消息推送响应体。"""

    topic: str
    seq: int


class TopicListOut(OutputModel):
    """指定推送方名下的主题列表响应体。"""

    publisher: str
    topics: list[str]

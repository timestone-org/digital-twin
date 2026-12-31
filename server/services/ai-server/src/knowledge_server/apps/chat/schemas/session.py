"""定义对话会话相关的请求与响应模型。"""

import uuid
from typing import Annotated, Any, ClassVar

from pydantic import AfterValidator, Field, StringConstraints

from knowledge_server.apps.chat.schemas.common import (
    InputModel,
    OutputModel,
    UpdateModel,
    Utc,
)

TITLE_MAX_LENGTH = 200  # 会话标题最大长度
SCOPE_MAX_BASES = 20  # 单次会话可限定的最大知识库数量


Title = Annotated[  # 会话标题字段类型
    str,
    StringConstraints(strip_whitespace=True, max_length=TITLE_MAX_LENGTH),
]


def _rejecting_empty(given: list[uuid.UUID]) -> list[uuid.UUID]:
    """拒绝空的知识库范围列表。

    Args: given。
    """
    if not given:
        raise ValueError("范围不能是空表：不限库请把 base_scope_ids 给成 null")
    return given


BaseScopeIds = Annotated[  # 知识库范围标识列表类型
    list[uuid.UUID],
    Field(max_length=SCOPE_MAX_BASES),
    AfterValidator(_rejecting_empty),
]


class ChatScopeBaseOut(OutputModel):
    """表示会话范围中的单个知识库摘要。"""

    base_id: uuid.UUID
    # 知识库名称，已删除时为空串
    name: str
    # 标识该知识库是否已不存在
    is_missing: bool


class ChatSessionOut(OutputModel):
    """表示对话会话的摘要响应。"""

    id: uuid.UUID
    user_id: uuid.UUID
    title: str
    # 检索范围，为空表示全部知识库
    base_scope: list[ChatScopeBaseOut] | None
    is_archived: bool
    row_version: int
    last_error: str | None
    created_at: Utc
    updated_at: Utc


class ChatStepOut(OutputModel):
    """表示对话回合中的单个执行步骤响应。"""

    id: uuid.UUID
    message_id: uuid.UUID
    seq: int
    kind: str
    name: str
    state: str
    input_json: dict[str, Any] | None
    output_json: dict[str, Any] | None
    error: str | None
    started_at: Utc | None
    ended_at: Utc | None
    created_at: Utc


class ChatCitationFigureOut(OutputModel):
    """表示回答引用中关联的图片元数据。"""

    id: uuid.UUID
    caption: str
    page: int | None


class ChatCitationOut(OutputModel):
    """表示回答引用的一条知识依据。"""

    marker: str
    chunk_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    base_name: str
    heading_path: str
    # 供展示的位置说明
    where: str
    page: int | None
    page_end: int | None
    text: str
    figures: list[ChatCitationFigureOut] = Field(
        default_factory=list[ChatCitationFigureOut]
    )


class ChatMessageOut(OutputModel):
    """表示包含执行步骤与引用依据的单条消息响应。"""

    id: uuid.UUID
    session_id: uuid.UUID
    seq: int
    role: str
    content_json: dict[str, Any]
    usage_json: dict[str, Any] | None
    created_at: Utc
    steps: list[ChatStepOut] = Field(default_factory=list[ChatStepOut])
    # 本条消息引用的依据列表
    citations: list[ChatCitationOut] = Field(
        default_factory=list[ChatCitationOut]
    )


class ChatSessionDetailOut(ChatSessionOut):
    """表示包含完整消息与步骤的会话详情响应。"""

    messages: list[ChatMessageOut] = Field(default_factory=list[ChatMessageOut])


class ChatSessionCreateIn(InputModel):
    """描述创建对话会话的请求参数。"""

    title: Title = ""
    # 限定知识库范围，缺省表示全部知识库
    base_scope_ids: BaseScopeIds | None = None


class ChatSessionUpdateIn(UpdateModel):
    """描述更新对话会话的请求参数。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset(  # 不接受空值的字段集合
        {"title", "is_archived", "expected_version"}
    )

    title: Title | None = None
    # 是否归档会话
    is_archived: bool | None = None
    # 知识库范围，显式为空表示恢复全部知识库
    base_scope_ids: BaseScopeIds | None = None
    # 期望的行版本号，用于并发冲突校验
    expected_version: int | None = Field(default=None, ge=1)

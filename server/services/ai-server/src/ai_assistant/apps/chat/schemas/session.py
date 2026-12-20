"""会话接口的入参与出参模型。"""

import uuid
from typing import Annotated, Any, ClassVar

from pydantic import AfterValidator, Field, StringConstraints, WithJsonSchema

from ai_assistant.apps.chat.enums import SURFACE_KINDS
from ai_assistant.apps.chat.schemas.common import (
    InputModel,
    OutputModel,
    UpdateModel,
    Utc,
)
from ai_assistant.settings import REASONING_EFFORTS

TITLE_MAX_LENGTH = 200  # 会话标题最大长度
SURFACE_REF_MAX_LENGTH = 128  # 工作面引用标识最大长度
PROFILE_MAX_LENGTH = 128  # 模型档位名称最大长度


def _known_surface_kind(value: str) -> str:
    """校验工作面取值属于已登记集合。

    Args: value。
    """
    if value not in SURFACE_KINDS:
        raise ValueError(f"未登记的工作面：{value}")
    return value


def _known_effort(value: str) -> str:
    """校验推理档位取值属于已登记集合。

    Args: value。
    """
    if value not in REASONING_EFFORTS:
        raise ValueError(f"未登记的推理档位：{value}")
    return value


# 已登记的工作面类型
SurfaceKind = Annotated[
    str,
    AfterValidator(_known_surface_kind),
    WithJsonSchema({"type": "string", "enum": list(SURFACE_KINDS)}),
]
# 工作面引用标识
SurfaceRef = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=SURFACE_REF_MAX_LENGTH,
    ),
]
# 会话标题（允许为空串）
Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=TITLE_MAX_LENGTH),
]


class SessionOut(OutputModel):
    """会话摘要信息及乐观锁版本号。"""

    id: uuid.UUID
    user_id: uuid.UUID
    title: str
    surface_kind: str
    surface_ref: str | None
    is_archived: bool
    row_version: int
    last_error: str | None
    # 会话绑定的模型档位与推理强度
    model_profile: str | None = None
    reasoning_effort: str | None = None
    created_at: Utc
    updated_at: Utc


class StepOut(OutputModel):
    """回合内的单个执行步骤。"""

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


class MessageOut(OutputModel):
    """会话消息及其关联步骤。"""

    id: uuid.UUID
    session_id: uuid.UUID
    seq: int
    role: str
    content_json: dict[str, Any]
    usage_json: dict[str, Any] | None
    created_at: Utc
    steps: list[StepOut] = Field(default_factory=list[StepOut])


class SessionDetailOut(SessionOut):
    """会话详情，包含按序号升序排列的消息与步骤。"""

    messages: list[MessageOut] = Field(default_factory=list[MessageOut])
    # 当前执行计划
    plan_json: dict[str, Any] | None = None


# 模型档位名称
ModelProfileName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=PROFILE_MAX_LENGTH
    ),
]
ReasoningEffort = Annotated[
    str,
    AfterValidator(_known_effort),
    WithJsonSchema({"type": "string", "enum": list(REASONING_EFFORTS)}),
]


class SessionCreateIn(InputModel):
    """创建会话入参；归属由调用者身份确定。"""

    surface_kind: SurfaceKind
    surface_ref: SurfaceRef | None = None
    title: Title = ""


class SessionUpdateIn(UpdateModel):
    """更新会话入参；缺省字段表示本次不修改。"""

    NON_NULLABLE: ClassVar[frozenset[str]] = frozenset(  # 不允许置空的字段
        {"title", "is_archived", "model_profile"}
    )

    title: Title | None = None
    # 归档状态；不删除历史消息
    is_archived: bool | None = None
    # 会话级模型档位与推理强度
    model_profile: ModelProfileName | None = None
    reasoning_effort: ReasoningEffort | None = None

"""对外服务面的入参与出参：部署、API 密钥、调用量、预测。

除创建密钥的当次回执外，其他出参不包含明文密钥；预测出参仅返回预测值与告警。
"""

import uuid
from typing import Annotated

from pydantic import (
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StringConstraints,
)

from platform_server.apps.modeling.models.deployment import (
    CODE_PATTERN,
    MAX_ROWS_CEILING,
)
from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas.common import (
    InputModel,
    Label,
    Note,
    OutputModel,
    Utc,
)

# 对外服务部署编码字段类型
ModelDeploymentCode = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=2,
        max_length=63,
        pattern=CODE_PATTERN,
    ),
]

# 对外模型单行输入载荷
OpenModelRow = dict[str, StrictBool | StrictFloat | StrictInt | str | None]


class ModelDeploymentCreateIn(InputModel):
    """开一个对外服务。"""

    code: ModelDeploymentCode
    model_version_id: uuid.UUID
    name: Label
    description: Note | None = None
    max_rows_per_call: int = Field(default=200, ge=1, le=MAX_ROWS_CEILING)
    rate_limit_per_minute: int = Field(default=60, ge=1, le=6000)


class ModelDeploymentUpdateIn(InputModel):
    """更新对外服务配置，服务编码不可修改。"""

    name: Label | None = None
    description: Note | None = None
    model_version_id: uuid.UUID | None = None
    is_enabled: bool | None = None
    max_rows_per_call: int | None = Field(
        default=None, ge=1, le=MAX_ROWS_CEILING
    )
    rate_limit_per_minute: int | None = Field(default=None, ge=1, le=6000)
    expected_revision: int | None = Field(default=None, ge=1)
    is_signature_change_confirmed: bool = False


class ModelDeploymentOut(OutputModel):
    """一个对外服务。"""

    id: uuid.UUID
    code: str
    model_version_id: uuid.UUID
    model_name: str
    model_version: int
    task: ModelTask = Field(description="部署固定模型版本的任务类型")
    invoke_url: str = Field(default="", description="推荐的 POST 调用路径")
    signature_url: str = Field(
        default="", description="输入输出签名的 GET 路径"
    )
    name: str
    description: str | None
    is_enabled: bool
    is_servable: bool
    unservable_reason: str | None
    max_rows_per_call: int
    rate_limit_per_minute: int
    key_count: int
    created_by_name: str | None
    created_at: Utc
    updated_at: Utc
    revision: int = 1


class ModelApiKeyCreateIn(InputModel):
    """铸一把新钥匙。"""

    name: Label
    expires_at: Utc | None = None


class ModelApiKeyOut(OutputModel):
    """对外服务的密钥信息，不包含明文密钥。"""

    id: uuid.UUID
    deployment_id: uuid.UUID
    name: str
    key_prefix: str
    expires_at: Utc | None
    revoked_at: Utc | None
    last_used_at: Utc | None
    created_by_name: str | None
    created_at: Utc


class ModelApiKeyMintedOut(ModelApiKeyOut):
    """新创建的密钥回执，仅本次包含明文密钥。"""

    plaintext: str


class ModelCallStatOut(OutputModel):
    """某一天的调用量。"""

    day: Utc
    total: int
    failed: int


class OpenModelPredictIn(InputModel):
    """一次对外预测请求。"""

    rows: list[OpenModelRow] = Field(min_length=1)


class OpenModelWarningOut(OutputModel):
    """预测过程中的单条输入告警信息。"""

    row: int = Field(
        description="请求 rows 的下标，从 0 开始。错误正文以 1 作为首行编号。"
    )
    column: str
    kind: str
    message: str


class OpenModelInfoOut(OutputModel):
    """算这一次的是哪个模型。"""

    code: str
    version: int


class OpenModelPredictOut(OutputModel):
    """一次对外预测的结果。"""

    model: OpenModelInfoOut
    predictions: list[float | None]
    warnings: list[OpenModelWarningOut] = Field(
        default_factory=list[OpenModelWarningOut]
    )

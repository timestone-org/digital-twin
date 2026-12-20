"""建模资源的删除预览与确认契约。"""

import uuid
from dataclasses import dataclass
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

ConfirmationToken = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
DeletionKind = Literal["pipeline", "run", "version"]


@dataclass(frozen=True)
class DeletionTarget:
    """表示待删除的建模资源类型与标识。"""

    kind: DeletionKind
    id: uuid.UUID


class ModelingDeletionIn(BaseModel):
    """表示确认删除建模资源的请求参数。"""

    model_config = ConfigDict(extra="forbid")

    confirmation_token: ConfirmationToken


class ModelingDeletionDeploymentOut(BaseModel):
    """表示受删除影响的服务部署摘要。"""

    id: uuid.UUID
    name: str
    code: str
    is_enabled: bool


class ModelingDeletionImpactOut(BaseModel):
    """表示建模资源删除前的影响范围与确认凭证。"""

    run_count: int
    version_count: int
    switch_count: int
    has_schedule: bool
    deployments: list[ModelingDeletionDeploymentOut]
    formula_codes: list[str]
    blocked_reason: str | None
    confirmation_token: ConfirmationToken

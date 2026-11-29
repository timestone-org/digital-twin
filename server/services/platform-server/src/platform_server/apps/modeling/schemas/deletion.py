"""建模资源的删除预览与确认契约。"""

import uuid
from dataclasses import dataclass
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

ConfirmationToken = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
DeletionKind = Literal["pipeline", "run", "version"]


@dataclass(frozen=True)
class DeletionTarget:
    kind: DeletionKind
    id: uuid.UUID


class ModelingDeletionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirmation_token: ConfirmationToken


class ModelingDeletionDeploymentOut(BaseModel):
    id: uuid.UUID
    name: str
    code: str
    is_enabled: bool


class ModelingDeletionImpactOut(BaseModel):
    run_count: int
    version_count: int
    switch_count: int
    has_schedule: bool
    deployments: list[ModelingDeletionDeploymentOut]
    formula_codes: list[str]
    blocked_reason: str | None
    confirmation_token: ConfirmationToken

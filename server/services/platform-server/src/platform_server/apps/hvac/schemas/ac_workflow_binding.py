"""定义空调预测工作流绑定相关的输入与输出模型。"""

import uuid
from typing import Annotated, Literal, Self

from pydantic import Field, model_validator

from platform_server.apps.hvac.schemas.common import (
    InputModel,
    Label,
    OutputModel,
)

type WorkflowKind = Literal[
    "hvac_startup", "hvac_shutdown", "hvac_shutdown_loss"
]
type WorkflowRunningSet = Annotated[
    tuple[Label, ...], Field(min_length=2, max_length=32)
]


class AcWorkflowBindingIn(InputModel):
    """房间、机组或服务组合的固定版本。"""

    kind: WorkflowKind
    serial: str | None = Field(default=None, min_length=1, max_length=64)
    running_set: WorkflowRunningSet | None = None
    model_version_id: uuid.UUID

    @model_validator(mode="after")
    def normalize_combination(self) -> Self:
        """规范组合顺序并拒绝不明确的范围。"""
        if self.running_set is None:
            return self
        if self.serial is not None:
            raise ValueError("单台机组与运行组合只能指定一项")
        if len(set(self.running_set)) != len(self.running_set):
            raise ValueError("运行组合不能重复指定机组")
        self.running_set = tuple(sorted(self.running_set))
        return self


class AcWorkflowBindingsIn(InputModel):
    """整体替换此空调模型的绑定。"""

    bindings: list[AcWorkflowBindingIn] = Field(max_length=128)


class AcWorkflowScopeOut(OutputModel):
    """工作流版本适用的房间、机组或组合。"""

    kind: WorkflowKind
    serial: str | None
    running_set: WorkflowRunningSet | None = None
    model_version_id: uuid.UUID


class AcWorkflowBindingAssessmentOut(OutputModel):
    """固定版本对当前预测配置的适用性。"""

    is_eligible: bool
    reason: str | None = None
    name: str | None = None
    version: int | None = None
    pipeline_id: uuid.UUID | None = None


class AcWorkflowBindingOut(AcWorkflowScopeOut):
    """当前固定版本及其适用性。"""

    assessment: AcWorkflowBindingAssessmentOut | None = None


class AcWorkflowCandidateOut(AcWorkflowScopeOut):
    """此房间可以选择的已发布模型版本。"""

    name: str
    version: int
    pipeline_id: uuid.UUID
    evaluation_mae: float | None = Field(
        default=None,
        description="版本评估节点记录的平均绝对误差，单位随工作流的评估目标",
    )
    evaluation_rmse: float | None = Field(
        default=None,
        description="版本评估节点记录的均方根误差，单位随工作流的评估目标",
    )

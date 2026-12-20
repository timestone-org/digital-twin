"""定义建模模板、实例、参数配置及部署的请求和响应契约。"""

import uuid

from pydantic import Field, JsonValue

from platform_server.apps.modeling.models.deployment import MAX_ROWS_CEILING
from platform_server.apps.modeling.protocols import ModelTask
from platform_server.apps.modeling.schemas.common import (
    InputModel,
    Label,
    Note,
    OutputModel,
    PipelineCode,
    Utc,
)
from platform_server.apps.modeling.schemas.deployment import ModelDeploymentCode
from platform_server.apps.modeling.schemas.operator import OperatorOut
from platform_server.apps.modeling.schemas.run import RunSummaryOut


class ModelingConfiguration(InputModel):
    """节点标识到完整参数配置的映射契约。"""

    nodes: dict[str, dict[str, JsonValue]] = Field(max_length=200)


class ModelingParameterNodeOut(OutputModel):
    """可配置节点及其当前参数与可见列契约。"""

    id: str
    alias: str
    operator: OperatorOut
    config: dict[str, JsonValue]
    known_columns: list[str] | None


class ModelingConfigurationOut(OutputModel):
    """模板或实例完整参数配置及校验结构契约。"""

    configuration: ModelingConfiguration
    json_schema: dict[str, JsonValue]
    nodes: list[ModelingParameterNodeOut]
    instance: "ModelingInstanceOut | None" = None


class ModelingTemplateCreateIn(InputModel):
    """从工作流创建建模模板的请求契约。"""

    pipeline_id: uuid.UUID
    name: Label
    description: Note | None = None


class ModelingTemplateUpdateIn(InputModel):
    """更新建模模板启用状态的请求契约。"""

    is_enabled: bool


class ModelingWorkflowCreateIn(InputModel):
    """从模板创建工作流的请求契约。"""

    code: PipelineCode
    name: Label
    description: Note | None = None
    folder_id: uuid.UUID | None = None


class ModelingTemplateOut(OutputModel):
    """建模模板摘要与元信息契约。"""

    id: uuid.UUID
    pipeline_id: uuid.UUID | None = Field(
        description="来源工作流；来源已删除时为空，模板快照仍可独立使用"
    )
    code: str
    name: str
    description: str | None
    version: int
    task: ModelTask = Field(description="此模板快照所产出模型的任务类型")
    node_count: int
    is_enabled: bool
    created_by_name: str
    created_at: Utc
    updated_at: Utc


class ModelingInstanceCreateIn(InputModel):
    """基于模板创建建模实例的请求契约。"""

    template_id: uuid.UUID
    code: PipelineCode
    name: Label
    description: Note | None = None
    configuration: ModelingConfiguration | None = None


class ModelingInstanceConfigureIn(InputModel):
    """更新建模实例参数及基础信息的请求契约。"""

    expected_revision: int = Field(ge=1)
    configuration: ModelingConfiguration
    name: Label | None = None
    description: Note | None = None


class ModelingInstanceOut(OutputModel):
    """建模实例详情及最近运行状态契约。"""

    id: uuid.UUID
    code: str
    name: str
    description: str | None
    template_id: uuid.UUID
    template_name: str
    template_version: int
    task: ModelTask = Field(
        description="此实例独立图所产出模型的任务类型，训练前即返回"
    )
    revision: int
    latest_run: RunSummaryOut | None
    created_at: Utc
    updated_at: Utc
    archived_at: Utc | None = None


class ModelingInstanceDeployIn(InputModel):
    """将实例模型版本发布为部署的请求契约。"""

    model_version_id: uuid.UUID
    code: ModelDeploymentCode
    name: Label
    description: Note | None = None
    max_rows_per_call: int = Field(default=200, ge=1, le=MAX_ROWS_CEILING)
    rate_limit_per_minute: int = Field(default=60, ge=1, le=6000)

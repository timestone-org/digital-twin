"""模型版本、文件夹与公式绑定的入参与出参契约。"""

import uuid

from pydantic import Field

from platform_server.apps.dataset.services import FormulaDefOut
from platform_server.apps.modeling.protocols import (
    ModelTask,
    ServingChannel,
)
from platform_server.apps.modeling.schemas.common import (
    FormulaCode,
    InputModel,
    Label,
    Note,
    OutputModel,
    Utc,
)


class ModelVersionCreateIn(InputModel):
    """把一次成功运行发布成一个版本。"""

    run_id: uuid.UUID
    name: Label
    description: Note | None = None


class ModelVersionUpdateIn(InputModel):
    """仅修改展示元数据，计算内容保持不可变。"""

    name: Label | None = None
    description: Note | None = None
    folder_id: uuid.UUID | None = None


class ModelVersionFolderIn(InputModel):
    """创建或重命名模型文件夹。"""

    name: Label


class ModelVersionFolderOut(OutputModel):
    """一个模型文件夹。"""

    id: uuid.UUID
    name: str


class ModelVersionSummaryOut(OutputModel):
    """版本列表里的一条。"""

    id: uuid.UUID
    pipeline_id: uuid.UUID
    run_id: uuid.UUID
    version: int
    name: str
    algo: str
    task: ModelTask
    is_servable: bool
    serving_channel: ServingChannel
    unservable_reason: str | None
    feature_keys: list[str]
    target_key: str | None
    created_by_name: str | None
    created_at: Utc
    instance_id: uuid.UUID | None = None
    archived_at: Utc | None = None
    folder_id: uuid.UUID | None = None
    deployment_count: int = 0
    deployments_url: str | None = None


class ModelVersionOut(ModelVersionSummaryOut):
    """版本详情，带指标、指纹与模型签名。"""

    signature: dict[str, object] = Field(default_factory=dict[str, object])
    has_legacy_utc_time_features: bool = False
    metrics: dict[str, float | None] = Field(
        default_factory=dict[str, float | None]
    )
    fingerprint: dict[str, object] = Field(default_factory=dict[str, object])
    description: str | None


class ModelBindingCreateIn(InputModel):
    """把一个版本绑到一条公式条目上。"""

    fx_code: str = Field(min_length=1, max_length=64)
    model_version_id: uuid.UUID


class ModelBindingUpdateIn(InputModel):
    """换版本或启停。两样都不给就是空操作。"""

    model_version_id: uuid.UUID | None = None
    is_enabled: bool | None = None
    is_remap_confirmed: bool = False


class ParamMapOut(OutputModel):
    """一个形参落到哪个特征列上。"""

    param: str
    feature: str


class ModelBindingUsageOut(OutputModel):
    """一条受影响的台账列。"""

    table_code: str
    column_key: str


class ModelBindingOut(OutputModel):
    """模型版本与公式条目的绑定关系。"""

    id: uuid.UUID
    fx_code: str
    model_version_id: uuid.UUID
    param_map: list[ParamMapOut]
    model_name: str | None = None
    model_version: int | None = None
    is_enabled: bool
    is_orphaned: bool
    created_by_name: str | None
    created_at: Utc
    updated_at: Utc


class ModelBindingImpactOut(ModelBindingOut):
    """绑定变更回执及受影响的台账列清单。"""

    usages: list[ModelBindingUsageOut] = Field(
        default_factory=list[ModelBindingUsageOut]
    )


class ModelFormulaRegisterIn(InputModel):
    """一键注册为公式。"""

    fx_code: FormulaCode


class ModelFormulaOut(OutputModel):
    """一键注册公式后返回的新建公式条目与绑定关系。"""

    formula: FormulaDefOut
    binding: ModelBindingOut

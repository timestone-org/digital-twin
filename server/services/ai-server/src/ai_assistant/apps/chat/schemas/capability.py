"""定义助手能力探测接口的响应模型。"""

from pydantic import BaseModel, ConfigDict, Field


class SkillOut(BaseModel):
    """能力清单中的单个技能元数据。"""

    model_config = ConfigDict(frozen=True)

    name: str
    title: str
    summary: str
    surface_kinds: list[str]
    required_codes: list[str] = Field(default_factory=list)


class ModelProfileOut(BaseModel):
    """可供选择的一路模型配置摘要。"""

    model_config = ConfigDict(frozen=True)

    id: str
    label: str
    is_ready: bool
    has_vision: bool
    models: list[str] = Field(default_factory=list[str])
    efforts: list[str] = Field(default_factory=list[str])


class CapabilityOut(BaseModel):
    """当前部署的助手整体能力描述。"""

    model_config = ConfigDict(frozen=True)

    is_model_enabled: bool
    skills: list[SkillOut]
    models: list[ModelProfileOut] = Field(default_factory=list[ModelProfileOut])
    default_model_id: str = ""
    default_effort: str = "medium"
    attachment_suffixes: list[str] = Field(default_factory=list[str])

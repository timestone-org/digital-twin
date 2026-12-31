"""定义技能元数据、集成配置与页面路由映射的校验模型。"""

from pydantic import BaseModel, ConfigDict, Field


class SkillMetadata(BaseModel):
    """技能入口文件的核心元数据校验模型。"""

    model_config = ConfigDict(extra="ignore", strict=True)
    name: str = Field(
        min_length=1, max_length=64, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
    )
    description: str = Field(min_length=1, max_length=1024)
    compatibility: str = Field(default="", max_length=500)


class SkillIntegration(BaseModel):
    """宿主维护的技能业务集成配置模型。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    name: str
    title: str
    surface_kinds: list[str] = Field(default_factory=list[str])
    required_codes: list[str] = Field(default_factory=list[str])
    server_tools: list[str] = Field(default_factory=list[str])
    client_tools: list[str] = Field(default_factory=list[str])


class SkillRoute(BaseModel):
    """单组页面路径到技能列表的映射配置模型。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    paths: list[str] = Field(min_length=1, max_length=100)
    skills: list[str] = Field(min_length=1, max_length=100)


class SkillRoutes(BaseModel):
    """页面路径与技能映射集合的配置模型。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    routes: list[SkillRoute] = Field(
        default_factory=list[SkillRoute], max_length=200
    )

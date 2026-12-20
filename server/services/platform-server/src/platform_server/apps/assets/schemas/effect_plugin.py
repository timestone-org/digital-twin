"""定义三维特效插件包的清单与接口数据模型。"""

import uuid
from typing import Annotated, Any, Literal

from pydantic import ConfigDict, Field, model_validator

from platform_server.apps.assets.schemas.common import (
    AssetName,
    InputModel,
    OutputModel,
    Utc,
    reject_non_finite_values,
)
from platform_server.apps.assets.schemas.effect import (
    Identifier,
    ModelEffectOption,
    ModelEffectVariableIn,
    Vec3,
)

PLUGIN_API_VERSION = 1  # 插件接口协议版本
MAX_PLUGIN_TAGS = 12  # 插件最大标签数量
MAX_TAG_LEN = 32  # 单个标签最大长度
MAX_PLUGIN_FIELDS = 64  # 配置字段最大数量
MAX_PLUGIN_GROUPS = 16  # 配置分组最大数量
MAX_PLUGIN_PRESETS = 32  # 内置预设最大数量

PluginCategory = Literal[
    "fluid",
    "thermal",
    "mechanics",
    "environment",
    "indicator",
    "material",
    "composite",
    "custom",
]
PluginSource = Literal["builtin", "uploaded"]
PluginRuntime = Literal["declarative", "shader", "esm"]
PluginStatus = Literal["draft", "published", "deprecated", "disabled"]
PluginStageGeometry = Literal["box", "cylinder", "sphere", "grid"]
ConfigFieldType = Literal[
    "number",
    "boolean",
    "string",
    "select",
    "color",
    "vec3",
    "path3d",
    "bbox3d",
    "nodeName",
    "nodeNameList",
    "materialName",
    "varRef",
    "list",
]
WhenOperator = Literal["eq", "neq", "in"]
WhenScope = Literal["self", "root"]

PluginSlug = Annotated[
    str,
    Field(
        min_length=2,
        max_length=64,
        pattern=r"^[a-z0-9][a-z0-9._-]{1,63}$",
    ),
]
SemVer = Annotated[
    str,
    Field(
        min_length=5,
        max_length=32,
        pattern=r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$",
    ),
]


class ConfigGroupSpec(InputModel):
    """配置面板里的字段分组。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=200)


class ConfigFieldWhen(InputModel):
    """字段级条件显隐规则。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    field: Identifier
    op: WhenOperator = "eq"
    value: Any = None
    scope: WhenScope = "self"


class ConfigFieldSpec(InputModel):
    """单个可由页面动态渲染的配置项描述。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=64)
    type: ConfigFieldType
    group: str = Field(default="", max_length=64)
    default: Any = None
    help: str = Field(default="", max_length=300)
    unit: str = Field(default="", max_length=16)
    min: float | None = None
    max: float | None = None
    step: float | None = None
    max_length: int | None = Field(default=None, alias="maxLength", ge=1)
    placeholder: str = Field(default="", max_length=120)
    min_points: int | None = Field(default=None, alias="minPoints", ge=2)
    max_items: int | None = Field(default=None, alias="maxItems", ge=1, le=64)
    options: list[ModelEffectOption] = Field(
        default_factory=list[ModelEffectOption], max_length=32
    )
    item_fields: list["ConfigFieldSpec"] = Field(
        default_factory=list["ConfigFieldSpec"],
        alias="itemFields",
        max_length=24,
    )
    when: ConfigFieldWhen | None = None

    @model_validator(mode="after")
    def _validate_nested(self) -> "ConfigFieldSpec":
        """校验字段选项、子字段及数值上下界约束。"""
        if self.type == "select" and len(self.options) == 0:
            raise ValueError(
                f"字段 {self.key} 为 select 类型时必须提供 options"
            )
        if self.type == "list" and len(self.item_fields) == 0:
            raise ValueError(
                f"字段 {self.key} 为 list 类型时必须提供 itemFields"
            )
        if (
            self.min is not None
            and self.max is not None
            and self.min > self.max
        ):
            raise ValueError(f"字段 {self.key} 的 min 不能大于 max")
        return self


ConfigFieldSpec.model_rebuild()


class ConfigSchemaSpec(InputModel):
    """插件可视化配置表单结构。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    groups: list[ConfigGroupSpec] = Field(
        default_factory=list[ConfigGroupSpec], max_length=MAX_PLUGIN_GROUPS
    )
    fields: list[ConfigFieldSpec] = Field(
        default_factory=list[ConfigFieldSpec], max_length=MAX_PLUGIN_FIELDS
    )

    @model_validator(mode="after")
    def _ensure_unique_keys(self) -> "ConfigSchemaSpec":
        """校验配置分组和字段标识无重复项。"""
        _unique([g.key for g in self.groups], "配置分组")
        _unique([f.key for f in self.fields], "配置字段")
        return self


class PluginCapabilitiesSpec(InputModel):
    """插件声明对目标模型的交互能力。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    has_xray: bool = Field(default=False, alias="supportsXray")
    is_material_modifier: bool = Field(
        default=False, alias="modifiesModelMaterials"
    )
    is_node_bound: bool = Field(default=False, alias="usesModelNodes")


class PluginPreviewCameraSpec(InputModel):
    """素材库默认预览视点。"""

    position: Vec3 = (4.5, 3.2, 5.2)
    target: Vec3 = (0.0, 1.2, 0.0)
    fov: float = Field(default=42.0, gt=5.0, lt=140.0)


class PluginPreviewSpec(InputModel):
    """素材库无挂载模型时的默认测试舞台配置。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    stage_geometry: PluginStageGeometry = Field(
        default="box", alias="stageGeometry"
    )
    stage_size: Vec3 = Field(default=(2.4, 2.4, 2.4), alias="stageSize")
    camera: PluginPreviewCameraSpec = Field(
        default_factory=PluginPreviewCameraSpec
    )


class PluginPresetSpec(InputModel):
    """插件内置一键试演预设。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=64)
    description: str = Field(default="", max_length=200)
    config: dict[str, Any] = Field(default_factory=dict[str, Any])
    variable_values: dict[str, float] = Field(
        default_factory=dict[str, float], alias="variableValues"
    )


class EffectPluginManifestIn(InputModel):
    """插件包 `plugin.json` 的严格入参契约。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    api_version: Literal[1] = Field(
        default=PLUGIN_API_VERSION, alias="apiVersion"
    )
    slug: PluginSlug
    name: AssetName
    version: SemVer
    category: PluginCategory
    runtime: PluginRuntime
    entry: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=500)
    author: str = Field(default="", max_length=128)
    license: str = Field(default="", max_length=64)
    thumbnail: str = Field(default="", max_length=200)
    tags: list[str] = Field(
        default_factory=list[str], max_length=MAX_PLUGIN_TAGS
    )
    capabilities: PluginCapabilitiesSpec = Field(
        default_factory=PluginCapabilitiesSpec
    )
    preview: PluginPreviewSpec = Field(default_factory=PluginPreviewSpec)
    variables: list[ModelEffectVariableIn] = Field(
        default_factory=list[ModelEffectVariableIn], max_length=64
    )
    config_schema: ConfigSchemaSpec = Field(
        default_factory=ConfigSchemaSpec, alias="configSchema"
    )
    presets: list[PluginPresetSpec] = Field(
        default_factory=list[PluginPresetSpec], max_length=MAX_PLUGIN_PRESETS
    )

    @model_validator(mode="after")
    def _validate_manifest(self) -> "EffectPluginManifestIn":
        """校验清单标识唯一性、标签长度及有限数值约束。"""
        _unique([v.key for v in self.variables], "变量")
        _unique([p.key for p in self.presets], "预设")
        for tag in self.tags:
            if not tag.strip() or len(tag.strip()) > MAX_TAG_LEN:
                raise ValueError(f"标签长度必须在 1–{MAX_TAG_LEN} 字符之间")
        reject_non_finite_values(self.model_dump(mode="python"))
        return self


def _unique(keys: list[str], label: str) -> None:
    """校验标识列表无重复项。

    Args: keys, label。
    """
    seen: set[str] = set()
    for item in keys:
        if item in seen:
            raise ValueError(f"{label}标识重复：{item}")
        seen.add(item)


class EffectPluginFileOut(OutputModel):
    """插件包内的单个文件清单项。"""

    path: str
    size_bytes: int
    content_type: str
    sha256: str


class EffectPluginRefOut(OutputModel):
    """引用某插件版本的模型特效摘要。"""

    asset_id: uuid.UUID
    asset_name: str
    effect_id: uuid.UUID
    effect_name: str


class EffectPluginVersionOut(OutputModel):
    """特效插件的单个不可变版本出参。"""

    id: uuid.UUID
    plugin_id: uuid.UUID
    version: str
    api_version: int
    runtime: str
    status: str
    entry_file: str
    package_size_bytes: int
    checksum: str
    manifest: dict[str, Any]
    files: list[EffectPluginFileOut]
    release_notes: str
    public_base_url: str
    reference_count: int
    published_at: Utc | None = None
    created_at: Utc
    updated_at: Utc
    created_by: str


class EffectPluginOut(OutputModel):
    """特效插件列表项出参。"""

    id: uuid.UUID
    slug: str
    name: str
    description: str
    category: str
    source: str
    runtime: str
    status: str
    latest_version: str
    tags: list[str]
    thumbnail_url: str
    reference_count: int
    latest_manifest: dict[str, Any]
    created_at: Utc
    updated_at: Utc
    created_by: str


class EffectPluginDetailOut(EffectPluginOut):
    """特效插件详情出参，包含全部版本列表与引用统计。"""

    versions: list[EffectPluginVersionOut]


class EffectPluginListOut(OutputModel):
    """分页特效插件列表出参。"""

    items: list[EffectPluginOut]
    page: int
    size: int
    total: int
    esm_enabled: bool


MAX_IMPORT_BASE64_LEN = 7_200_000  # 导入包 Base64 最大长度
MAX_THUMBNAIL_DATA_URL_LEN = 1_000_000  # 封面 Data URL 最大长度


class EffectPluginThumbnailIn(InputModel):
    """上传或更新特效插件封面的 Base64 Data URL 入参。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    data_url: str = Field(min_length=32, max_length=MAX_THUMBNAIL_DATA_URL_LEN)


class EffectPluginImportIn(InputModel):
    """表示导入特效插件包的请求模型。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    filename: str = Field(
        default="plugin.dtefx.zip", min_length=1, max_length=200
    )
    archive_base64: str = Field(min_length=4, max_length=MAX_IMPORT_BASE64_LEN)
    should_auto_publish: bool = Field(default=False, alias="auto_publish")
    release_notes: str = Field(default="", max_length=1000)


class EffectPluginImportOut(OutputModel):
    """导入插件包后的响应体：返回插件信息、新版本与安检摘要。"""

    plugin: EffectPluginOut
    version: EffectPluginVersionOut
    security_warnings: list[str] = Field(default_factory=list[str])

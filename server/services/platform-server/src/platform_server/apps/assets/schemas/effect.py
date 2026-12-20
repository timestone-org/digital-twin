"""定义模型特效包的请求校验、清单抽取与响应模型。"""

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

EFFECT_SCHEMA_VERSION = 1  # 默认特效包结构版本
MAX_EFFECT_BYTES = 2 * 1024 * 1024  # 特效包最大字节数
MAX_DESCRIPTION_LEN = 500  # 特效说明最大长度
MAX_KEY_LEN = 64  # 标识字段最大长度
MAX_LABEL_LEN = 64  # 显示标签最大长度
MAX_ITEMS_PER_SECTION = 64  # 单个配置分区最大条目数

EffectVarKind = Literal["number", "boolean", "enum"]
EffectLayerKind = Literal["airflow", "thermal", "mechanics", "holoFloor"]
ScenarioOperator = Literal["gt", "gte", "lt", "lte"]
Vec3 = tuple[float, float, float]
Identifier = Annotated[
    str,
    Field(min_length=1, max_length=MAX_KEY_LEN, pattern=r"^[A-Za-z0-9_-]+$"),
]


class ModelEffectOption(OutputModel):
    """枚举型特效变量的一个选项。"""

    value: str = Field(min_length=1, max_length=MAX_KEY_LEN)
    label: str = Field(min_length=1, max_length=MAX_LABEL_LEN)


class ModelEffectVariableIn(InputModel):
    """特效包声明的一个可绑定变量。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=MAX_LABEL_LEN)
    unit: str = Field(default="", max_length=16)
    kind: EffectVarKind = "number"
    default_value: float | bool | str = Field(default=0, alias="defaultValue")
    min: float | None = None
    max: float | None = None
    step: float | None = None
    description: str = Field(default="", max_length=200)
    options: list[ModelEffectOption] = Field(
        default_factory=list[ModelEffectOption], max_length=32
    )


class ModelEffectThemeIn(InputModel):
    """特效包声明的一套材质与舞台视觉主题。"""

    model_config = ConfigDict(
        extra="allow",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=MAX_LABEL_LEN)
    swatch: str = Field(default="#00d2ff", max_length=32)


class ModelEffectLayerIn(InputModel):
    """特效包声明的一个可开关三维特效图层。"""

    model_config = ConfigDict(
        extra="allow",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=MAX_LABEL_LEN)
    kind: EffectLayerKind
    default_enabled: bool = Field(default=True, alias="defaultEnabled")


class ModelEffectCameraPresetIn(InputModel):
    """特效包推荐的一个局部坐标系观察视点。"""

    key: Identifier
    label: str = Field(min_length=1, max_length=MAX_LABEL_LEN)
    position: Vec3
    target: Vec3
    fov: float = Field(default=42.0, gt=5.0, lt=140.0)


class ModelEffectScenarioConditionIn(InputModel):
    """自动工况切换的一条变量比较条件。"""

    model_config = ConfigDict(
        extra="forbid",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    var: Identifier
    op: ScenarioOperator = "gte"
    value: float = 0.0


class ModelEffectScenarioIn(InputModel):
    """特效包声明的一个自动工况场景。"""

    model_config = ConfigDict(
        extra="allow",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=MAX_LABEL_LEN)
    color: str = Field(default="#00e5ff", max_length=32)
    description: str = Field(default="", max_length=200)
    all_of: list[ModelEffectScenarioConditionIn] = Field(
        default_factory=list[ModelEffectScenarioConditionIn],
        max_length=32,
        alias="all",
    )
    any_of: list[ModelEffectScenarioConditionIn] = Field(
        default_factory=list[ModelEffectScenarioConditionIn],
        max_length=32,
        alias="any",
    )
    layer_overrides: dict[str, bool] = Field(
        default_factory=dict[str, bool],
        alias="layerOverrides",
    )
    preset_values: dict[str, float] = Field(
        default_factory=dict[str, float],
        alias="presetValues",
    )


class ModelEffectCoordTransformIn(InputModel):
    """特效局部坐标到模型局部坐标的刚体/等比变换。"""

    position: Vec3 = (0.0, 0.0, 0.0)
    rotation: Vec3 = (0.0, 0.0, 0.0)
    scale: float = Field(default=1.0, gt=0.0, le=10000.0)


class ModelEffectPluginInstanceIn(InputModel):
    """表示模型特效方案中的一个插件实例条目。"""

    model_config = ConfigDict(
        extra="ignore",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    key: Identifier
    label: str = Field(min_length=1, max_length=MAX_LABEL_LEN)
    plugin_id: str = Field(default="", max_length=64, alias="pluginId")
    plugin_slug: str = Field(
        min_length=2,
        max_length=64,
        pattern=r"^[a-z0-9][a-z0-9._-]{1,63}$",
        alias="pluginSlug",
    )
    plugin_version: str = Field(
        min_length=5,
        max_length=32,
        pattern=r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$",
        alias="pluginVersion",
    )
    default_enabled: bool = Field(default=True, alias="defaultEnabled")
    config: dict[str, Any] = Field(default_factory=dict[str, Any])


class ModelEffectDefinitionIn(InputModel):
    """表示声明式模型特效包的定义正文。"""

    model_config = ConfigDict(
        extra="allow",
        str_strip_whitespace=True,
        populate_by_name=True,
        allow_inf_nan=False,
    )

    schema_version: int = Field(
        default=EFFECT_SCHEMA_VERSION, ge=1, le=2, alias="schemaVersion"
    )
    name: str = Field(default="", max_length=128)
    description: str = Field(default="", max_length=MAX_DESCRIPTION_LEN)
    coord_transform: ModelEffectCoordTransformIn | None = Field(
        default=None, alias="coordTransform"
    )
    variables: list[ModelEffectVariableIn] = Field(
        default_factory=list[ModelEffectVariableIn],
        max_length=MAX_ITEMS_PER_SECTION,
    )
    themes: list[ModelEffectThemeIn] = Field(
        default_factory=list[ModelEffectThemeIn],
        max_length=MAX_ITEMS_PER_SECTION,
    )
    xray: dict[str, Any] | None = None
    layers: list[ModelEffectLayerIn] = Field(
        default_factory=list[ModelEffectLayerIn],
        max_length=MAX_ITEMS_PER_SECTION,
    )
    plugins: list[ModelEffectPluginInstanceIn] = Field(
        default_factory=list[ModelEffectPluginInstanceIn],
        max_length=MAX_ITEMS_PER_SECTION,
    )
    camera_presets: list[ModelEffectCameraPresetIn] = Field(
        default_factory=list[ModelEffectCameraPresetIn],
        max_length=MAX_ITEMS_PER_SECTION,
        alias="cameraPresets",
    )
    scenarios: list[ModelEffectScenarioIn] = Field(
        default_factory=list[ModelEffectScenarioIn],
        max_length=MAX_ITEMS_PER_SECTION,
    )

    @model_validator(mode="after")
    def _ensure_unique_keys(self) -> "ModelEffectDefinitionIn":
        """校验定义内各分区标识唯一且不包含非有限数值。"""
        _check_unique([v.key for v in self.variables], "变量")
        _check_unique([t.key for t in self.themes], "主题")
        _check_unique([layer.key for layer in self.layers], "图层")
        _check_unique([item.key for item in self.plugins], "插件实例")
        _check_unique([p.key for p in self.camera_presets], "预设视点")
        _check_unique([s.key for s in self.scenarios], "工况场景")
        reject_non_finite_values(self.model_dump(mode="python"))
        return self


def _check_unique(keys: list[str], label: str) -> None:
    """校验标识列表无重复项。

    Args: keys, label。
    """
    seen: set[str] = set()
    for item in keys:
        if item in seen:
            raise ValueError(f"{label}标识重复：{item}")
        seen.add(item)


class ModelEffectCreateIn(InputModel):
    """为三维模型素材新增一份特效包。"""

    name: AssetName
    description: str = Field(default="", max_length=MAX_DESCRIPTION_LEN)
    definition: ModelEffectDefinitionIn


class ModelEffectUpdateIn(InputModel):
    """更新模型特效名称、说明或重新上传定义正文。"""

    name: AssetName | None = None
    description: str | None = Field(
        default=None, max_length=MAX_DESCRIPTION_LEN
    )
    definition: ModelEffectDefinitionIn | None = None


class ModelEffectVariableOut(OutputModel):
    """清单中的一个变量摘要。"""

    key: str
    label: str
    unit: str
    kind: str
    default_value: float | bool | str
    min: float | None = None
    max: float | None = None
    step: float | None = None
    description: str = ""
    options: list[ModelEffectOption] = Field(
        default_factory=list[ModelEffectOption]
    )


class ModelEffectThemeOut(OutputModel):
    """清单中的一个主题摘要。"""

    key: str
    label: str
    swatch: str


class ModelEffectLayerOut(OutputModel):
    """清单中的一个图层摘要。"""

    key: str
    label: str
    kind: str
    default_enabled: bool


class ModelEffectCameraPresetOut(OutputModel):
    """清单中的一个推荐视点。"""

    key: str
    label: str
    position: Vec3
    target: Vec3
    fov: float


class ModelEffectScenarioOut(OutputModel):
    """清单中的一个自动工况摘要，供编辑器快捷试演与标签展示。"""

    key: str
    label: str
    color: str
    description: str = ""
    preset_values: dict[str, float] = Field(default_factory=dict[str, float])


class ModelEffectManifestOut(OutputModel):
    """特效包清单，供素材库与孪生编辑器配置界面直接消费。"""

    variables: list[ModelEffectVariableOut] = Field(
        default_factory=list[ModelEffectVariableOut]
    )
    themes: list[ModelEffectThemeOut] = Field(
        default_factory=list[ModelEffectThemeOut]
    )
    layers: list[ModelEffectLayerOut] = Field(
        default_factory=list[ModelEffectLayerOut]
    )
    has_xray: bool = False
    camera_presets: list[ModelEffectCameraPresetOut] = Field(
        default_factory=list[ModelEffectCameraPresetOut]
    )
    scenarios: list[ModelEffectScenarioOut] = Field(
        default_factory=list[ModelEffectScenarioOut]
    )


class ModelEffectOut(OutputModel):
    """挂在三维模型素材下的一份模型特效元信息。"""

    id: uuid.UUID
    asset_id: uuid.UUID
    name: str
    description: str
    schema_version: int
    size_bytes: int
    checksum: str
    manifest: ModelEffectManifestOut
    created_at: Utc
    updated_at: Utc
    created_by: str


def _extract_variables(
    definition: ModelEffectDefinitionIn,
) -> list[ModelEffectVariableOut]:
    """从特效定义提取变量摘要列表。

    Args: definition。
    """
    return [
        ModelEffectVariableOut(
            key=v.key,
            label=v.label,
            unit=v.unit,
            kind=v.kind,
            default_value=v.default_value,
            min=v.min,
            max=v.max,
            step=v.step,
            description=v.description,
            options=list(v.options),
        )
        for v in definition.variables
    ]


def _extract_scenarios(
    definition: ModelEffectDefinitionIn,
) -> list[ModelEffectScenarioOut]:
    """从特效定义提取工况摘要列表。

    Args: definition。
    """
    return [
        ModelEffectScenarioOut(
            key=s.key,
            label=s.label,
            color=s.color,
            description=s.description,
            preset_values=dict(s.preset_values),
        )
        for s in definition.scenarios
    ]


def extract_manifest(
    definition: ModelEffectDefinitionIn,
) -> ModelEffectManifestOut:
    """从特效定义提取精简清单摘要。

    Args: definition。
    """
    return ModelEffectManifestOut(
        variables=_extract_variables(definition),
        themes=[
            ModelEffectThemeOut(key=t.key, label=t.label, swatch=t.swatch)
            for t in definition.themes
        ],
        layers=[
            *[
                ModelEffectLayerOut(
                    key=layer.key,
                    label=layer.label,
                    kind=layer.kind,
                    default_enabled=layer.default_enabled,
                )
                for layer in definition.layers
            ],
            *[
                ModelEffectLayerOut(
                    key=item.key,
                    label=item.label,
                    kind=item.plugin_slug,
                    default_enabled=item.default_enabled,
                )
                for item in definition.plugins
            ],
        ],
        has_xray=(
            definition.xray is not None
            or any(
                item.plugin_slug == "builtin.material-theme-xray"
                for item in definition.plugins
            )
        ),
        camera_presets=[
            ModelEffectCameraPresetOut(
                key=p.key,
                label=p.label,
                position=p.position,
                target=p.target,
                fov=p.fov,
            )
            for p in definition.camera_presets
        ],
        scenarios=_extract_scenarios(definition),
    )
